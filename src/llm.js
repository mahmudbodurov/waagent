const https = require('https');
const { OLLAMA_MODEL, OLLAMA_URL, PERSONAS } = require('./config');
const config = require('./config'); // keys are read live (the panel can change them)
const { logger } = require('./logger');
const { loadGroupConfig } = require('./group-config');
const { formatHistoryWithMeta, recordTokenUsage } = require('./history');
const { callLLMWithTools } = require('./tools/calling');
const { normalizeTokenUsage } = require('./providers/token-usage');
const { getCurrentTimeContext } = require('./time-context');

function recordOllamaGenerateUsage(json, source) {
  const usage = normalizeTokenUsage('ollama', json);
  if (!usage) return;
  logger.info(
    `[USAGE] provider=ollama model=${OLLAMA_MODEL} source=${source} input=${usage.inputTokens} output=${usage.outputTokens} total=${usage.totalTokens} cache_hit=${usage.cacheHitTokens} cache_miss=${usage.cacheMissTokens}${usage.reasoningTokens ? ` reasoning=${usage.reasoningTokens}` : ''}`
  );
  try {
    recordTokenUsage({
      provider: 'ollama',
      model: OLLAMA_MODEL,
      usage
    });
  } catch (err) {
    logger.warn(`[USAGE] Failed to persist generate usage: ${err.message}`);
  }
}

function getPersonaPrompt(gid) {
  const config = loadGroupConfig(gid);
  const persona = PERSONAS[config.persona] || PERSONAS.default;
  const sulkPrompt =
    config.sulkState === 'sulking'
      ? ` Internal mood: you are currently sulking in a light, playful, conversational way because ${config.sulkReason || 'the recent conversation made that feel natural'}. Let the conversation flow, vibe, language, and mood decide whether to mention this. Do not use fixed sulking wording. Stay useful and answer real questions. Skipped directed replies in this sulking episode: ${Number(config.sulkSkippedCount) || 0}. You may naturally acknowledge prior silence only if it fits.`
      : '';
  return `${persona} NEVER insult anyone's mother, sister, or family. NEVER use sexual or body-part insults. NEVER be aggressive or rude unless the insult persona is active. If you don't know something, say you don't know — never make up facts, dates, numbers, or weather. Keep responses natural and unpredictable.${sulkPrompt} ${getCurrentTimeContext()}`;
}

async function askLLMForRegex(userInput) {
  const prompt = `Generate a JavaScript regex pattern for the word or phrase: "${userInput}"

Rules:
- Match ONLY variations of "${userInput}" itself — same word in different spellings, typos, accents, and common abbreviations.
- Do NOT add translations or synonyms in other languages. Do NOT add related but different words.
- Use word boundaries (\\b).
- Keep it as NARROW as possible. Prefer false negatives over false positives.
- Return ONLY the raw regex pattern string. No explanation, no slashes, no flags.

Examples:
Input: "turgay" -> \\bturg[ae]y\\b
Input: "isa" -> \\bisa\\b
Input: "gele bilmirem" -> \\bg[eə]l[eə]?\\s*bilmir(əm)?\\b
Input: "salam" -> \\bs[aə]l[aə]m\\b`;

  const body = JSON.stringify({
    model: OLLAMA_MODEL,
    prompt,
    stream: false,
    options: { temperature: 0.1 }
  });
  try {
    const res = await new Promise((resolve, reject) => {
      const req = https.request(
        OLLAMA_URL,
        {
          method: 'POST',
          timeout: 30000,
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(body),
            Authorization: `Bearer ${config.OLLAMA_API_KEY}`
          }
        },
        resolve
      );
      req.on('error', reject);
      req.on('timeout', () => {
        req.destroy();
        reject(new Error('LLM regex request timed out'));
      });
      req.write(body);
      req.end();
    });
    let data = '';
    for await (const chunk of res) data += chunk;
    const json = JSON.parse(data);
    recordOllamaGenerateUsage(json, 'regex');
    const raw = (json.response || '').trim();
    let pattern = raw.replace(/^[\s/`]+|[\s/`]+$/g, '');
    pattern = pattern.split(/\n/)[0].trim();
    pattern = pattern.replace(/\(\?[imsmx]+\)/g, '');
    pattern = pattern.replace(/^\/+|\/+[gimsuy]*$/g, '');
    new RegExp(pattern);
    return pattern;
  } catch (err) {
    logger.error('LLM regex generation failed:', err.message);
    return null;
  }
}

async function callLLM(prompt, temperature = 0.1) {
  const body = JSON.stringify({
    model: OLLAMA_MODEL,
    prompt,
    stream: false,
    options: { temperature }
  });
  try {
    const res = await new Promise((resolve, reject) => {
      const req = https.request(
        OLLAMA_URL,
        {
          method: 'POST',
          timeout: 30000,
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(body)
          }
        },
        resolve
      );
      req.on('error', reject);
      req.on('timeout', () => {
        req.destroy();
        reject(new Error('LLM request timed out'));
      });
      req.write(body);
      req.end();
    });
    let data = '';
    for await (const chunk of res) data += chunk;
    const json = JSON.parse(data);
    recordOllamaGenerateUsage(json, 'generate');
    return (json.response || '').trim();
  } catch {
    return null;
  }
}

async function askLLMSummary(contextMessages) {
  const lines = formatHistoryWithMeta(contextMessages.slice(-30));
  const prompt = `Summarize this group chat in 3-5 short bullet points. Don't hold back — if people are swearing, being toxic, or saying wild shit, capture that accurately. Don't sanitize or soften anything. Swearing is fine, but never insult anyone's mother or sister. Use the same language as the chat (Azerbaijani, English, Russian, Turkish, or mix). Refer to users by name. Swearing is fine, but never insult anyone's mother or sister.

Chat:
${lines}

Reply with ONLY the bullet points, no intro or outro.`;
  const result = await callLLM(prompt, 0.3);
  return result;
}

async function askLLMTasks(contextMessages) {
  const lines = formatHistoryWithMeta(contextMessages.slice(-30));
  const prompt = `Extract action items and commitments from this group chat. List who committed to doing what (refer to users by name). Include implicit commitments like "I'll send it", "let me check", "coming tomorrow", "işim var". Use the same language as the chat.

Chat:
${lines}

Reply with a numbered list. Format: "1. Name — what they said they'd do". If no action items found, say "No action items found."`;
  const result = await callLLM(prompt, 0.2);
  return result;
}

async function askLLMDecide(contextMessages, topic) {
  const lines = formatHistoryWithMeta(contextMessages.slice(-30));
  const prompt = `Analyze this group chat and summarize what was decided or discussed about: "${topic}". If there's a clear consensus or decision, state it. If opinions are split, list the different positions and who holds them (refer to users by name). If the topic wasn't discussed, say so. Use the same language as the chat. Don't sugarcoat — if people disagreed aggressively or shit got messy, say so. Swearing is fine, but never insult anyone's mother or sister.

Chat:
${lines}

Reply concisely in 2-4 sentences.`;
  const result = await callLLM(prompt, 0.3);
  return result;
}

async function askLLMTranslate(text, targetLang) {
  const langNames = {
    az: 'Azerbaijani',
    en: 'English',
    ru: 'Russian',
    tr: 'Turkish',
    de: 'German',
    fr: 'French',
    es: 'Spanish',
    ar: 'Arabic',
    zh: 'Chinese',
    ja: 'Japanese',
    ko: 'Korean'
  };
  const lang = langNames[targetLang] || targetLang;
  const prompt = `Translate the following message to ${lang}. Preserve the exact tone — including slang, profanity, sarcasm, and emojis. Don't censor or soften anything, but never insult anyone's mother or sister. If someone said "fuck you", translate it, don't change it to "I disagree". Reply with ONLY the translation, nothing else.

Message: "${text}"`;
  const result = await callLLM(prompt, 0.1);
  return result;
}

async function askLLMMood(contextMessages) {
  const lines = formatHistoryWithMeta(contextMessages.slice(-20));
  const prompt = `Analyze the mood of this group chat. Pick an emoji that represents the vibe, then give a short description (1-2 sentences). Be brutally honest — if everyone's being a bunch of assholes, say so. If it's boring as fuck, say that. Don't sugarcoat anything. Swearing is fine, but never insult anyone's mother or sister. Use the same language as the chat.

Chat:
${lines}

Reply format: emoji — description. Example: 😂🔥 — Everyone's roasting the shit out of each other, absolute chaos, zero productivity.`;
  const result = await callLLM(prompt, 0.4);
  return result;
}

async function askLLMFollowups(contextMessages) {
  const lines = formatHistoryWithMeta(contextMessages.slice(-30));
  const prompt = `Given this group chat, identify any commitments, promises, or pending items that someone should follow up on. Focus on things like "I'll send it later", "let me check", "coming tomorrow", "I'll handle it", etc. Refer to users by name. Use the same language as the chat. ${getCurrentTimeContext()}

Chat:
${lines}

List each as: "Name — committed to do X" or say "No pending follow-ups." Be specific about what was promised.`;
  const result = await callLLM(prompt, 0.2);
  return result;
}

async function askLLMRoast(contextMessages, targetName) {
  const lines = formatHistoryWithMeta(contextMessages.slice(-20)) || 'No recent messages.';
  const prompt = `Roast ${targetName} based on what they've said in this group chat. Be funny, savage, and creative. Don't hold back but never bring up anyone's mother or sister. Use the same language as the chat. Keep it to 2-3 sentences max.

Chat:
${lines}

Roast of ${targetName}:`;
  const result = await callLLM(prompt, 0.7);
  return result;
}

async function askLLMVibecheck(contextMessages) {
  const lines = formatHistoryWithMeta(contextMessages.slice(-15)) || 'No recent messages.';
  const prompt = `Rate the energy/vibe of this group chat from 1-10 and give a one-line description. Be concise, raw, and funny. Use the same language as the chat. Swearing is fine, but never insult anyone's mother or sister.

Chat:
${lines}

Format: X/10 — one line description`;
  const result = await callLLM(prompt, 0.5);
  return result;
}

async function askLLMFact(contextMessages) {
  const lines = formatHistoryWithMeta(contextMessages.slice(-10)) || 'No recent messages.';
  const prompt = `Based on what people are talking about in this chat, share a fun or interesting fact related to the topic. Be casual and short (1-2 sentences). If the chat is too random, share a random fun fact. Use the same language as the chat.

Chat:
${lines}

Fact:`;
  const result = await callLLM(prompt, 0.5);
  return result;
}

async function askLLM8ball(question) {
  const prompt = `You are a sarcastic, funny magic 8-ball. Answer the question with attitude. Be creative, don't just say "yes" or "no". Use the same language as the question. Swearing is fine but never insult anyone's mother or sister. Keep it to 1-2 sentences.

Question: ${question}

Answer:`;
  const result = await callLLM(prompt, 0.6);
  return result;
}

async function askLLMPin(contextMessages) {
  const lines = formatHistoryWithMeta(contextMessages.slice(-30)) || 'No recent messages.';
  const prompt = `Extract all important information from this chat: links, phone numbers, addresses, dates, prices, names mentioned, and any other useful data. Format as a clean list. If nothing important found, say "Nothing to pin." Use the same language as the chat.

Chat:
${lines}

Pinned info:`;
  const result = await callLLM(prompt, 0.2);
  return result;
}

async function askLLMTldr(contextMessages, count) {
  const lines = formatHistoryWithMeta(contextMessages.slice(-count)) || 'No messages.';
  const prompt = `Give a very concise TL;DR of these ${count} messages in 1-2 sentences max. Don't hold back — if people are being dumb, say so. Swearing is fine but never insult anyone's mother or sister. Use the same language as the chat.

Messages:
${lines}

TL;DR:`;
  const result = await callLLM(prompt, 0.3);
  return result;
}

async function askLLMDebate(contextMessages, topic) {
  const lines = formatHistoryWithMeta(contextMessages.slice(-10)) || 'No recent messages.';
  const prompt = `Argue both sides of "${topic}" — first make a strong case FOR it (2-3 sentences), then AGAINST it (2-3 sentences). Be persuasive, funny, and a bit unhinged for each side. Use the same language as the chat. Swearing is fine but never insult anyone's mother or sister.

Chat context:
${lines}

FOR ${topic}:
AGAINST ${topic}:`;
  const result = await callLLM(prompt, 0.5);
  return result;
}

async function askLLMRedefine(word, contextMessages) {
  const lines = formatHistoryWithMeta(contextMessages.slice(-15)) || 'No recent messages.';
  const prompt = `Redefine the word "${word}" in a funny, sarcastic, or group-context way. Keep it short (1-2 sentences). Be creative, absurd, or based on what's happening in the chat. Swearing is fine but never insult anyone's mother or sister. Use the same language as the chat.

Chat:
${lines}

${word}:`;
  const result = await callLLM(prompt, 0.6);
  return result;
}

async function askLLMForSurprise(contextMessages, triggerWords, quotedText) {
  const lines = formatHistoryWithMeta(contextMessages.slice(-10)) || 'No recent messages.';
  const triggerHint =
    triggerWords.length > 0
      ? `\nAvailable trigger words: ${triggerWords.map((w) => `"${w}"`).join(', ')}\nIf a trigger word fits the conversation, prefer it. Otherwise, suggest a fun search term.`
      : '';
  const quotedBlock = quotedText
    ? `\n\nThe user is replying to this message: "${quotedText}" — focus on this as the main context for the sticker.`
    : '';
  const prompt = `Based on the recent group chat, suggest a short search term (1-3 words) to find a sticker that fits. Be raw, direct, and uncensored — match the actual vibe of the conversation: angry, sarcastic, horny, dumb, chaotic, whatever it is. Don't sanitize or soft-pedal it. Swearing is fine, but never insult anyone's mother or sister. If people are roasting each other, suggest something savage. If they're being weird, suggest something unhinged. Be real, not polite.${triggerHint}${quotedBlock}

Recent conversation:
${lines}

Reply with ONLY the search term. No explanation. Examples: "laughing", "what the fuck", "disgusted", "cat screaming", "turgay", "you suck".`;

  const body = JSON.stringify({
    model: OLLAMA_MODEL,
    prompt,
    stream: false,
    options: { temperature: 0.5 }
  });
  try {
    const res = await new Promise((resolve, reject) => {
      const req = https.request(
        OLLAMA_URL,
        {
          method: 'POST',
          timeout: 30000,
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(body)
          }
        },
        resolve
      );
      req.on('error', reject);
      req.on('timeout', () => {
        req.destroy();
        reject(new Error('LLM surprise request timed out'));
      });
      req.write(body);
      req.end();
    });
    let data = '';
    for await (const chunk of res) data += chunk;
    const raw = (JSON.parse(data).response || '').trim();
    if (!raw || raw.toLowerCase() === 'none') return null;
    const term = raw.replace(/[""']/g, '').split(/\n/)[0].trim();
    if (triggerWords.length > 0) {
      const match =
        triggerWords.find((w) => term.toLowerCase() === w.toLowerCase()) ||
        triggerWords.find((w) => term.toLowerCase().includes(w.toLowerCase()));
      if (match) return match;
    }
    return term || null;
  } catch {
    return null;
  }
}

module.exports = {
  getPersonaPrompt,
  getCurrentTimeContext,
  askLLMForRegex,
  callLLMWithTools,
  callLLM,
  askLLMSummary,
  askLLMTasks,
  askLLMDecide,
  askLLMTranslate,
  askLLMMood,
  askLLMFollowups,
  askLLMRoast,
  askLLMVibecheck,
  askLLMFact,
  askLLM8ball,
  askLLMPin,
  askLLMTldr,
  askLLMDebate,
  askLLMRedefine,
  askLLMForSurprise
};
