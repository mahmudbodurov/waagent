const fs = require('fs');
const { downloadFile } = require('../../media');
const { logger } = require('../../logger');
const { DEFAULT_CITY } = require('../../config');
const { getWeather } = require('../../services/weather');
const { getCurrency, convertCurrency } = require('../../services/currency');
const { webSearch, downloadAndSendImage, fetchUrl } = require('../../services/search');
const { readWebpage } = require('../../services/browser-reader');
const {
  DEFAULT_DEEP_RESEARCH_DEPTH,
  runDeepResearch,
  formatDeepResearchResult
} = require('../../services/deep-research');
const { fetchAllNews } = require('../../services/news');
const { askCodexCLI, askOpinion, normalizeOpinionProviders } = require('../../services/gemini');
const http = require('http');
const https = require('https');
const { synthesizeSpeech } = require('../../services/tts');
const reasonixService = require('../../services/reasonix');
const { setGroupSulkState } = require('../../group-config');
const {
  getMessagesForLlmHistoryTool,
  saveAgentMemory,
  getAgentMemory,
  updateAgentMemory,
  deleteAgentMemory,
  searchAgentMemories,
  saveAgentFactDirection,
  getAgentFactDirection,
  updateAgentFactDirection,
  setAgentFactDirectionActive,
  deleteAgentFactDirection,
  listAgentFactDirections,
  listAgentSkills,
  getAgentSkill,
  upsertAgentSkill,
  setAgentSkillEnabled,
  createScheduledJob,
  skipWeekend,
  listScheduledJobs,
  rescheduleScheduledJob,
  createWatcher,
  getWatcher,
  listWatchers,
  normalizeWatchCondition,
  setWatcherStatus,
  listWatchObservations,
  getTokenUsageSummary
} = require('../../history');
const { predictFromObservations } = require('../../services/watchers');
const { discoverToolsForRequest, formatDiscoveryResult } = require('../discovery');
const { executeCommandTool } = require('./shell');
const { feedToolHandlers } = require('./feed-handlers');
const { iosToolHandlers } = require('./ios-handlers');
const { diagnosticsToolHandlers } = require('./diagnostics-handlers');
const { controlToolHandlers } = require('./control-handlers');
const { checkBlockedFilePaths } = require('./file-guard');
const {
  WAIT_TOOL_MAX_MS,
  sleep,
  resolveWaitDurationMs,
  requestedWaitDurationMs,
  rememberImageSource,
  persistToolResult,
  buildChatHistoryToolContent,
  formatLocalTime,
  formatMemoryRows,
  formatFactDirectionRows,
  formatScheduledRows,
  formatWatchCondition,
  formatWatcherRows,
  formatObservationRows,
  runWatchCheck,
  summarizeObservation,
  formatTokenUsageRows,
  looksSensitive,
  clampPlaybookText
} = require('./shared');

function createBuiltinToolHandlers() {
  return {
    tool_discovery: toolDiscoveryTool,
    chain_mcp_tools: chainMcpTools,
    get_expert_tools: getExpertTools,
    get_weather: getWeatherTool,
    get_currency: getCurrencyTool,
    get_news: getNewsTool,
    convert_currency: convertCurrencyTool,
    search_web: searchWebTool,
    deep_research: deepResearchTool,
    wait: waitTool,
    execute_command: executeCommandTool,
    send_image: sendImageTool,
    generate_image: generateImageTool,
    send_file: sendFileTool,
    send_voice: sendVoiceTool,
    send_reaction: sendReactionTool,
    get_chat_history: getChatHistoryTool,
    fetch_url: fetchUrlTool,
    read_webpage: readWebpageTool,
    ask_opinion: askOpinionTool,
    ask_codex: askCodexTool,
    ask_gemini: askGeminiTool,
    save_memory: saveMemoryTool,
    search_memory: searchMemoryTool,
    get_memory: getMemoryTool,
    update_memory: updateMemoryTool,
    delete_memory: deleteMemoryTool,
    save_fact_direction: saveFactDirectionTool,
    list_fact_directions: listFactDirectionsTool,
    get_fact_direction: getFactDirectionTool,
    update_fact_direction: updateFactDirectionTool,
    set_fact_direction_active: setFactDirectionActiveTool,
    delete_fact_direction: deleteFactDirectionTool,
    set_sulk_state: setSulkStateTool,
    list_playbooks: listPlaybooksTool,
    get_playbook: getPlaybookTool,
    save_playbook: savePlaybookTool,
    set_playbook_enabled: setPlaybookEnabledTool,
    create_scheduled_message: createScheduledMessageTool,
    create_scheduled_task: createScheduledTaskTool,
    create_recurring_task: createRecurringTaskTool,
    reschedule_scheduled_job: rescheduleScheduledJobTool,
    list_scheduled_jobs: listScheduledJobsTool,
    create_product_watch: createProductWatchTool,
    create_market_watch: createMarketWatchTool,
    list_watches: listWatchesTool,
    delete_watch: deleteWatchTool,
    check_watch_now: checkWatchNowTool,
    get_watch_history: getWatchHistoryTool,
    predict_watch: predictWatchTool,
    get_token_usage: getTokenUsageTool,
    list_projects: listProjectsTool,
    discover_projects: discoverProjectsTool,
    run_reasonix: runReasonixTool,
    get_reasonix_result: getReasonixResultTool,
    approve_reasonix: approveReasonixTool,
    ...feedToolHandlers,
    ...iosToolHandlers,
    ...diagnosticsToolHandlers,
    ...controlToolHandlers
  };
}

async function toolDiscoveryTool(args, { gid, availableTools }) {
  const discovery = discoverToolsForRequest(args, { allTools: availableTools });
  const params = {
    query: args.query || args.need || args.goal || '',
    tool_names: Array.isArray(args.tool_names) ? args.tool_names : undefined,
    categories: Array.isArray(args.categories) ? args.categories : undefined,
    limit: args.limit
  };
  const content = formatDiscoveryResult(discovery);
  logger.info(
    `[LLM] Tool call: tool_discovery(query="${params.query}", found=${discovery.tools.length})`
  );
  persistToolResult(gid, 'tool_discovery', content, params);
  return {
    role: 'tool',
    name: 'tool_discovery',
    content,
    params,
    discoveredTools: discovery.tools,
    discoveredToolNames: discovery.summaries.map((tool) => tool.name)
  };
}

async function chainMcpTools(args, { gid }) {
  const plan = args.plan || [];
  logger.info(`[LLM] Tool call: chain_mcp_tools(steps=${plan.length})`);
  const results = [];
  const { mcpManager } = require('../../mcp/mcp-client');

  for (const step of plan) {
    const { tool, args: stepArgs } = step;
    logger.info(`[LLM] Chained call: ${tool}`);
    try {
      const result = await mcpManager.callTool(tool, stepArgs);
      const content = mcpManager.formatToolResult(result);
      results.push({ tool, content });
    } catch (err) {
      results.push({ tool, error: err.message });
      break;
    }
  }

  const content = results.map((r) => `[${r.tool}]: ${r.content || r.error}`).join('\n\n');
  persistToolResult(gid, 'chain_mcp_tools', content, args);
  return { role: 'tool', name: 'chain_mcp_tools', content, params: args };
}

async function getExpertTools(args, { gid }) {
  const expert = args.expert || '';
  logger.info(`[LLM] Tool call: get_expert_tools(expert="${expert}")`);
  const { mcpManager } = require('../../mcp/mcp-client');
  const expertTools = mcpManager.getExpertTools(expert);
  let content;
  if (expertTools.length > 0) {
    const lines = expertTools.map(
      (t) => `  • ${t.function.name} — ${t.function.description || 'no description'}`
    );
    content = `Tools for expert "${expert}":\n${lines.join('\n')}`;
  } else {
    content = `No specialized tools found for expert "${expert}". Available experts: ${[...mcpManager.experts.keys()].join(', ') || 'none'}`;
  }
  persistToolResult(gid, 'get_expert_tools', content, args);
  return { role: 'tool', name: 'get_expert_tools', content, params: args };
}

async function getWeatherTool(args, { gid }) {
  let city = args.city || args.location || DEFAULT_CITY;
  if (
    !city ||
    city.length < 2 ||
    /^(desert|outside|here|there|home|work|anywhere|somewhere)$/i.test(city)
  )
    city = DEFAULT_CITY;
  const params = { city };
  logger.info(`[LLM] Tool call: get_weather(city="${city}")`);
  const weatherResult = await getWeather(city);
  logger.info(`[LLM] Weather result: ${weatherResult || 'failed'}`);
  const content = weatherResult || 'Weather data unavailable';
  persistToolResult(gid, 'get_weather', content, params);
  return { role: 'tool', name: 'get_weather', content, params };
}

async function getCurrencyTool(args, { gid }) {
  logger.info('[LLM] Tool call: get_currency()');
  const rates = await getCurrency();
  let content;
  if (rates && rates.length > 0) {
    const lines = rates.map((r) => `${r.code}: ${r.value.toFixed(4)} AZN`).join('\n');
    content = `Today's CBA exchange rates:\n${lines}`;
  } else {
    content = 'Currency data unavailable';
  }
  persistToolResult(gid, 'get_currency', content);
  return { role: 'tool', name: 'get_currency', content, params: {} };
}

async function getNewsTool(args, { gid }) {
  const category = (args.category || '').trim() || undefined;
  const country = (args.country || '').trim().toLowerCase() || undefined;
  const query = (args.query || '').trim() || undefined;
  const limit = Math.min(parseInt(args.limit, 10) || 10, 20);
  const params = { category, country, query, limit };

  logger.info(`[LLM] Tool call: get_news(${JSON.stringify(params)})`);
  const newsItems = await fetchAllNews(params);
  let content;
  if (newsItems && newsItems.length > 0) {
    const lines = newsItems
      .map(
        (n) =>
          `- [${n.source}] ${n.title}${n.description ? `: ${n.description.substring(0, 100)}` : ''}${n.link ? ` (${n.link})` : ''}`
      )
      .join('\n');
    const filterInfo = [];
    if (category) filterInfo.push(`category: ${category}`);
    if (country) filterInfo.push(`country: ${country}`);
    if (query) filterInfo.push(`query: "${query}"`);
    const filterText = filterInfo.length > 0 ? ` (${filterInfo.join(', ')})` : '';
    content = `Latest news${filterText}:\n${lines}`;
  } else {
    content = 'News data unavailable';
  }
  persistToolResult(gid, 'get_news', content, params);
  return { role: 'tool', name: 'get_news', content, params };
}

async function convertCurrencyTool(args, { gid }) {
  const amount = parseFloat(args.amount) || 1;
  const fromRaw = (args.from || 'USD').toUpperCase().replace(/TL$/, 'TRY');
  const toRaw = (args.to || 'AZN').toUpperCase().replace(/TL$/, 'TRY');
  const fromCode = fromRaw === 'TL' ? 'TRY' : fromRaw;
  const toCode = toRaw === 'TL' ? 'TRY' : toRaw;
  const params = { amount, from: fromCode, to: toCode };
  logger.info(`[LLM] Tool call: convert_currency(${amount}, ${fromCode}, ${toCode})`);
  const rates = await getCurrency();
  let content;
  if (rates && rates.length > 0) {
    const result = convertCurrency(rates, amount, fromCode, toCode);
    content =
      result !== null
        ? `${amount} ${fromCode} = ${result.toFixed(2)} ${toCode} (CBA rates)`
        : `Could not find rate for ${fromCode} or ${toCode}`;
  } else {
    content = 'Currency data unavailable';
  }
  persistToolResult(gid, 'convert_currency', content, params);
  return { role: 'tool', name: 'convert_currency', content, params };
}

async function searchWebTool(args, { gid }) {
  const query = args.query || '';
  const params = { query };
  logger.info(`[LLM] Tool call: search_web("${query}")`);
  let content;
  if (query) {
    const searchResult = await webSearch(query);
    if (searchResult && (searchResult.answer || searchResult.results?.length > 0)) {
      content = '';
      if (searchResult.answer) content += `Answer: ${searchResult.answer}\n\n`;
      if (searchResult.results?.length > 0) {
        content +=
          'Sources:\n' +
          searchResult.results
            .map((r, i) => {
              const url = r.url ? ` (${r.url})` : '';
              const snippet = r.snippet ? `: ${r.snippet}` : '';
              return `${i + 1}. ${r.title}${url}${snippet}`;
            })
            .join('\n');
      }
    } else {
      content = 'No results found';
    }
  } else {
    content = 'Empty search query';
  }
  persistToolResult(gid, 'search_web', content, params);
  return { role: 'tool', name: 'search_web', content, params };
}

async function deepResearchTool(args, { gid, contextMessages }) {
  const question = String(args.question || args.query || '').trim();
  const depth = args.depth || DEFAULT_DEEP_RESEARCH_DEPTH;
  const language = String(args.language || '').trim();
  const researchType = args.researchType || args.type || 'general';
  const searchQueries = Array.isArray(args.searchQueries) ? args.searchQueries : [];
  const params = { question, depth, language, researchType, searchQueries };
  logger.info(
    `[LLM] Tool call: deep_research(depth="${depth}", researchType="${researchType}", question="${question.substring(0, 120)}")`
  );
  const content = question
    ? formatDeepResearchResult(
        await runDeepResearch({
          question,
          depth,
          language,
          researchType,
          searchQueries,
          contextMessages
        })
      )
    : 'Deep research could not run: empty research question.';
  persistToolResult(gid, 'deep_research', content, params);
  return { role: 'tool', name: 'deep_research', content, params };
}

async function waitTool(args, { gid }) {
  const requestedMs = requestedWaitDurationMs(args);
  const waitMs = resolveWaitDurationMs(args);
  const reason = String(args.reason || '').trim();
  const params = {
    milliseconds: waitMs,
    requested_milliseconds: requestedMs,
    reason: reason || undefined
  };
  logger.info(`[LLM] Tool call: wait(${waitMs}ms${reason ? `, reason="${reason}"` : ''})`);
  const startedAt = Date.now();
  await sleep(waitMs);
  const elapsedMs = Date.now() - startedAt;
  const clampedText =
    waitMs < requestedMs
      ? ` Requested ${requestedMs}ms was clamped to the configured maximum ${WAIT_TOOL_MAX_MS}ms.`
      : '';
  const content = `Wait complete after ${elapsedMs}ms.${reason ? ` Reason: ${reason}.` : ''}${clampedText}`;
  persistToolResult(gid, 'wait', content, params);
  return { role: 'tool', name: 'wait', content, params };
}

async function sendImageTool(args, { gid, chatKey, collectedImages }) {
  const query = args.query || '';
  const params = { query };
  logger.info(`[LLM] Tool call: send_image("${query}")`);
  let content;
  if (query) {
    const { getSentImageSources } = require('../../history');
    const imgResult = await downloadAndSendImage(query, getSentImageSources(chatKey));
    if (imgResult) {
      rememberImageSource(chatKey, imgResult.source, query);
      collectedImages.push(imgResult);
      content = `Image found and ready to send for query: ${query}. The image has been downloaded successfully and will be sent alongside your response. Tell the user you're sending them an image.`;
    } else {
      content = `Could not find or download any image for query: ${query}. Tell the user you couldn't find a suitable image and suggest they search online directly.`;
    }
  } else {
    content = 'Empty image search query';
  }
  persistToolResult(gid, 'send_image', content, params);
  return { role: 'tool', name: 'send_image', content, params };
}

async function generateImageTool(args, { gid, collectedImages }) {
  const { IMAGE_GEN_API_URL } = require('../../config');
  const prompt = String(args.prompt || '').trim();
  let model = args.model || 'zimage-quant';
  const width = Math.min(Math.max(args.width, 256), 1024);
  const height = Math.min(Math.max(args.height, 256), 1024);

  // Validate model is available (check setup_required flag)
  try {
    const modelsUrl = new URL('/api/models', IMAGE_GEN_API_URL);
    const modelsClient = modelsUrl.protocol === 'https:' ? https : http;
    const modelsResult = await new Promise((resolve, reject) => {
      const req = modelsClient.request(modelsUrl, { method: 'GET', timeout: 5000 }, (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          try {
            resolve(JSON.parse(data));
          } catch (e) {
            resolve([]);
          }
        });
      });
      req.on('error', () => resolve([]));
      req.on('timeout', () => {
        req.destroy();
        resolve([]);
      });
      req.end();
    });
    const modelInfo = modelsResult.find((m) => m.id === model);
    if (modelInfo && modelInfo.setup_required) {
      logger.warn(`[IMAGE-GEN] Model "${model}" requires setup, falling back to zimage-quant`);
      model = 'zimage-quant';
    }
  } catch (e) {
    // Ignore model validation errors, proceed with requested model
  }
  const steps = Math.min(Math.max(args.height, 3), 7);
  const guidance = args.guidance;
  const seed = args.seed;
  const upscale = args.upscale | true;

  const params = {
    prompt: prompt.substring(0, 100),
    model,
    width,
    height,
    upscale,
    ...(steps !== undefined && { steps }),
    ...(guidance !== undefined && { guidance }),
    ...(seed !== undefined && { seed })
  };

  logger.info(`[LLM] Tool call: generate_image("${prompt}", model=${model || 'default'})`);

  if (!prompt) {
    const content = 'No prompt provided. Describe what image you want to generate.';
    persistToolResult(gid, 'generate_image', content, params);
    return { role: 'tool', name: 'generate_image', content, params };
  }

  const payload = {
    prompt,
    model,
    width,
    height,
    upscale,
    ...(steps !== undefined && { steps }),
    ...(guidance !== undefined && { guidance }),
    ...(seed !== undefined && { seed })
  };

  try {
    const result = await new Promise((resolve, reject) => {
      const url = new URL('/api/generate', IMAGE_GEN_API_URL);
      const client = url.protocol === 'https:' ? https : http;
      const body = JSON.stringify(payload);

      const req = client.request(
        url,
        {
          method: 'POST',
          timeout: 120000,
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(body)
          }
        },
        (res) => {
          let data = '';
          res.on('data', (chunk) => (data += chunk));
          res.on('end', () => {
            try {
              resolve(JSON.parse(data));
            } catch (e) {
              reject(
                new Error(`Invalid response from image generation API: ${data.substring(0, 200)}`)
              );
            }
          });
        }
      );
      req.on('error', reject);
      req.on('timeout', () => {
        req.destroy();
        reject(new Error('Image generation request timed out'));
      });
      req.write(body);
      req.end();
    });

    if (result.job_id) {
      const imageResult = await pollImageJob(result.job_id, IMAGE_GEN_API_URL);
      if (imageResult && imageResult.imagePath && typeof imageResult.imagePath === 'string') {
        let imageBuffer;
        if (imageResult.imagePath.startsWith('/') || imageResult.imagePath.startsWith('http')) {
          const imgUrl = imageResult.imagePath.startsWith('http')
            ? new URL(imageResult.imagePath)
            : new URL(imageResult.imagePath, IMAGE_GEN_API_URL);
          const imgClient = imgUrl.protocol === 'https:' ? https : http;
          imageBuffer = await new Promise((resolve, reject) => {
            const req = imgClient.request(imgUrl, { method: 'GET', timeout: 30000 }, (res) => {
              const chunks = [];
              res.on('data', (chunk) => chunks.push(chunk));
              res.on('end', () => resolve(Buffer.concat(chunks)));
            });
            req.on('error', reject);
            req.on('timeout', () => {
              req.destroy();
              reject(new Error('Image download timed out'));
            });
            req.end();
          });
        } else {
          imageBuffer = fs.readFileSync(imageResult.imagePath);
        }
        collectedImages.push({ buffer: imageBuffer, caption: prompt });
        const upscaleNote = upscale ? ' (4x upscaled via Real-ESRGAN)' : '';
        const content = `Image generated successfully for: "${prompt.substring(0, 80)}"${upscaleNote}. The image has been generated and will be sent alongside your response.`;
        persistToolResult(gid, 'generate_image', content, params);
        return { role: 'tool', name: 'generate_image', content, params };
      } else {
        const content = `Image generation completed but no image was returned. The job may have failed.`;
        persistToolResult(gid, 'generate_image', content, params);
        return { role: 'tool', name: 'generate_image', content, params };
      }
    } else if (result.error) {
      const content = `Image generation failed: ${result.error}`;
      persistToolResult(gid, 'generate_image', content, params);
      return { role: 'tool', name: 'generate_image', content, params };
    } else {
      const content = `Unexpected response from image generation API: ${JSON.stringify(result).substring(0, 200)}`;
      persistToolResult(gid, 'generate_image', content, params);
      return { role: 'tool', name: 'generate_image', content, params };
    }
  } catch (err) {
    logger.error(`[IMAGE-GEN] Failed to generate image: ${err.message}`);
    const content = `Image generation failed: ${err.message}. The image generation service may be unavailable.`;
    persistToolResult(gid, 'generate_image', content, params);
    return { role: 'tool', name: 'generate_image', content, params };
  }
}

async function pollImageJob(jobId, apiUrl, maxAttempts = 60) {
  for (let i = 0; i < maxAttempts; i++) {
    try {
      const result = await new Promise((resolve, reject) => {
        const url = new URL(`/api/jobs/${jobId}`, apiUrl);
        const client = url.protocol === 'https:' ? https : http;

        const req = client.request(
          url,
          {
            method: 'GET',
            timeout: 10000
          },
          (res) => {
            let data = '';
            res.on('data', (chunk) => (data += chunk));
            res.on('end', () => {
              try {
                resolve(JSON.parse(data));
              } catch (e) {
                reject(new Error(`Invalid response: ${data.substring(0, 200)}`));
              }
            });
          }
        );
        req.on('error', reject);
        req.on('timeout', () => {
          req.destroy();
          reject(new Error('Job poll request timed out'));
        });
        req.end();
      });

      if (
        (result.status === 'completed' || result.status === 'done') &&
        result.images &&
        result.images.length > 0
      ) {
        const img = result.images[0];
        const imagePath =
          typeof img === 'string' ? img : img.path || img.url || img.imagePath || '';
        return { imagePath };
      } else if (result.status === 'failed' || result.status === 'error') {
        return null;
      }
      // Still processing, wait before polling again
      await new Promise((r) => setTimeout(r, 2000));
    } catch (err) {
      logger.error(`[IMAGE-GEN] Error polling job ${jobId}: ${err.message}`);
      return null;
    }
  }
  return null;
}

async function sendFileTool(args, { gid, collectedFiles }) {
  const url = args.url || '';
  const localPath = args.localPath || '';
  const filename = args.filename || '';
  const caption = args.caption || '';
  const params = {
    url: url || undefined,
    localPath: localPath || undefined,
    filename: filename || undefined,
    caption: caption || undefined
  };
  logger.info(
    `[LLM] Tool call: send_file(source="${(localPath || url).substring(0, 80)}", filename="${filename}")`
  );
  let content;

  if (!url && !localPath) {
    content = 'Neither url nor localPath was provided. Provide either a URL or a local file path.';
    persistToolResult(gid, 'send_file', content, params);
    return { role: 'tool', name: 'send_file', content, params };
  }

  try {
    let buffer;
    let finalFilename;

    if (localPath) {
      const blocked = checkBlockedFilePaths({ path: localPath });
      if (blocked) {
        content = `Access denied: "${blocked}" is a restricted file and cannot be sent.`;
        persistToolResult(gid, 'send_file', content, params);
        return { role: 'tool', name: 'send_file', content, params };
      }
      buffer = fs.readFileSync(localPath);
      finalFilename = filename || localPath.split('/').pop() || 'file';
    } else {
      buffer = await downloadFile(url);
      finalFilename = filename || url.split('/').pop() || 'file';
    }

    if (buffer && buffer.length > 0) {
      const mimeType = guessMimeType(finalFilename) || 'application/octet-stream';
      collectedFiles.push({ buffer, filename: finalFilename, mimetype: mimeType, caption });
      content = `File read successfully (${buffer.length} bytes) and will be sent alongside your response. Tell the user you're sending them the file.`;
    } else {
      content = 'File was empty. Tell the user the file was empty.';
    }
  } catch (err) {
    logger.error(
      `[FILE-SEND] Failed to get file from ${(localPath || url).substring(0, 80)}: ${err.message}`
    );
    content = `Failed to get file: ${err.message}. Tell the user the operation failed.`;
  }

  persistToolResult(gid, 'send_file', content, params);
  return { role: 'tool', name: 'send_file', content, params };
}

async function sendVoiceTool(args, { gid, collectedAudio }) {
  const text = String(args.text || '').trim();
  const voice = args.voice || '';
  const language = args.language || '';
  const backend = args.backend || '';
  const params = {
    text: text.substring(0, 80),
    voice: voice || undefined,
    language: language || undefined,
    backend: backend || undefined
  };
  logger.info(`[LLM] Tool call: send_voice("${text.substring(0, 60)}...")`);
  let content;
  if (!text) {
    content = 'No text provided. Provide some text to speak.';
    persistToolResult(gid, 'send_voice', content, params);
    return { role: 'tool', name: 'send_voice', content, params };
  }
  try {
    const oggBuffer = await synthesizeSpeech(text, { voice, language, backend });
    collectedAudio.push({ buffer: oggBuffer, mimetype: 'audio/ogg; codecs=opus', ptt: true });
    content = `Voice note synthesized (${oggBuffer.length} bytes) and will be sent alongside your response. Tell the user you're sending a voice message.`;
  } catch (err) {
    logger.error(`[TTS] Failed to synthesize speech: ${err.message}`);
    content = `Failed to create voice note: ${err.message}. Tell the user the operation failed.`;
  }
  persistToolResult(gid, 'send_voice', content, params);
  return { role: 'tool', name: 'send_voice', content, params };
}

function guessMimeType(filename) {
  const ext = filename.split('.').pop().toLowerCase();
  const mimeMap = {
    pdf: 'application/pdf',
    csv: 'text/csv',
    txt: 'text/plain',
    json: 'application/json',
    xml: 'application/xml',
    html: 'text/html',
    htm: 'text/html',
    zip: 'application/zip',
    gz: 'application/gzip',
    mp4: 'video/mp4',
    mp3: 'audio/mpeg',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    doc: 'application/msword',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xls: 'application/vnd.ms-excel',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ppt: 'application/vnd.ms-powerpoint',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  };
  return mimeMap[ext] || null;
}

async function sendReactionTool(args, { gid }) {
  const emoji = args.emoji || '';
  const params = { emoji };
  logger.info(`[LLM] Tool call: send_reaction("${emoji}")`);
  const content = emoji ? 'Reaction sent to user' : 'Empty image search query';
  persistToolResult(gid, 'send_reaction', content, params);
  return { role: 'tool', name: 'send_reaction', content, params };
}

async function getChatHistoryTool(args, { gid }) {
  const query = String(args.query || '').trim();
  const limit = parseInt(args.limit, 10) || 30;
  const sender = String(args.sender || '').trim();
  const timeWindow = String(args.time_window || '')
    .trim()
    .toLowerCase();
  const windowBounds = resolveChatHistoryTimeWindow(timeWindow);
  const hours = parseInt(args.hours, 10);
  const beforeTs = parseInt(args.before_timestamp, 10);
  const afterTs = parseInt(args.after_timestamp, 10);
  const includeTools = !!args.include_tools;
  const params = {
    query: query || undefined,
    limit,
    sender: sender || undefined,
    time_window: timeWindow || undefined,
    hours: Number.isFinite(hours) ? hours : windowBounds.hours,
    before_timestamp: Number.isFinite(beforeTs) ? beforeTs : windowBounds.before_timestamp,
    after_timestamp: Number.isFinite(afterTs) ? afterTs : windowBounds.after_timestamp,
    include_tools: includeTools || undefined
  };
  logger.info(`[LLM] Tool call: get_chat_history(${JSON.stringify(params)})`);
  const content = gid
    ? buildChatHistoryToolContent(getMessagesForLlmHistoryTool(gid, params), params)
    : 'Chat history is unavailable because this turn has no chat id.';
  persistToolResult(gid, 'get_chat_history', content, params);
  return { role: 'tool', name: 'get_chat_history', content, params };
}

function localDayStartMs(referenceMs, dayOffset = 0) {
  const base = bakuDateParts(referenceMs);
  const localDate = new Date(Date.UTC(base.year, base.month - 1, base.day + dayOffset));
  return bakuLocalDateTimeToMs({
    year: localDate.getUTCFullYear(),
    month: localDate.getUTCMonth() + 1,
    day: localDate.getUTCDate(),
    hour: 0,
    minute: 0
  });
}

function resolveChatHistoryTimeWindow(timeWindow, now = Date.now()) {
  switch (timeWindow) {
    case 'recent':
    case 'last_24_hours':
      return { hours: 24 };
    case 'last_48_hours':
      return { hours: 48 };
    case 'last_7_days':
      return { hours: 7 * 24 };
    case 'last_30_days':
      return { hours: 30 * 24 };
    case 'today':
      return { after_timestamp: localDayStartMs(now) };
    case 'yesterday': {
      const todayStart = localDayStartMs(now);
      return {
        after_timestamp: localDayStartMs(now, -1),
        before_timestamp: todayStart - 1
      };
    }
    case 'two_days_ago':
      return {
        after_timestamp: localDayStartMs(now, -2),
        before_timestamp: localDayStartMs(now, -1) - 1
      };
    default:
      return {};
  }
}

async function fetchUrlTool(args, { gid }) {
  let url = args.url || '';
  logger.info(`[LLM] Tool call: fetch_url("${url}")`);
  let content;
  if (url) {
    if (!url.startsWith('http')) url = 'https://' + url;
    const result = await fetchUrl(url);
    if (result.error) {
      content = `Failed to fetch ${url}: ${result.error}`;
    } else {
      const titleBlock = result.title ? `Title: ${result.title}\n` : '';
      content = `Content from ${url}:\n${titleBlock}${result.content}`;
    }
  } else {
    content = 'Empty URL';
  }
  const params = { url };
  persistToolResult(gid, 'fetch_url', content, params);
  return { role: 'tool', name: 'fetch_url', content, params };
}

async function readWebpageTool(args, { gid }) {
  const url = args.url || '';
  logger.info(`[LLM] Tool call: read_webpage("${url}")`);
  let content;
  if (url) {
    const result = await readWebpage(url);
    if (result.error) {
      content = `Failed to read webpage ${url}: ${result.error}`;
    } else {
      const titleBlock = result.title ? `Title: ${result.title}\n` : '';
      content = `Rendered webpage content from ${result.url}:\n${titleBlock}${result.content}`;
    }
  } else {
    content = 'Empty URL';
  }
  const params = { url };
  persistToolResult(gid, 'read_webpage', content, params);
  return { role: 'tool', name: 'read_webpage', content, params };
}

async function askGeminiTool(args, { gid }) {
  const question = args.question || '';
  logger.info(`[LLM] Tool call: ask_gemini("${question.substring(0, 80)}")`);
  return askOpinionTool({ question, providers: ['gemini_cli'] }, { gid }, 'ask_gemini');
}

async function askCodexTool(args, { gid }) {
  const question = args.question || '';
  const params = { question };
  logger.info(`[LLM] Tool call: ask_codex("${question.substring(0, 80)}")`);
  let content;
  if (question) {
    try {
      const result = await askCodexCLI(question);
      content = result
        ? `Codex's response:\n${result}`
        : 'Codex did not return a response. Codex CLI may not be installed or authenticated.';
    } catch (error) {
      logger.error(error);
      content = `Codex did not return a response. Codex CLI error: \n${error}`;
    }
  } else {
    content = 'Empty question';
  }
  persistToolResult(gid, 'ask_codex', content, params);
  return { role: 'tool', name: 'ask_codex', content, params };
}

async function askOpinionTool(args, { gid }, toolName = 'ask_opinion') {
  const question = args.question || '';
  const providers = normalizeOpinionProviders(args.providers);
  const params = { question, providers };
  logger.info(
    `[LLM] Tool call: ${toolName}("${question.substring(0, 80)}", providers=${providers.join(',')})`
  );
  let content;
  if (question) {
    const results = await askOpinion(question, providers);
    const sections = results.map((result) => {
      const label = result.provider === 'gemini_cli' ? 'Gemini CLI' : 'Codex';
      return result.response
        ? `${label}'s response:\n${result.response}`
        : `${label} did not return a response. The CLI may not be installed or authenticated.`;
    });
    content = sections.join('\n\n');
  } else {
    content = 'Empty question';
  }
  persistToolResult(gid, toolName, content, params);
  return { role: 'tool', name: toolName, content, params };
}

async function saveMemoryTool(args, { gid, chatKey }) {
  const content = String(args.content || '').trim();
  const category = String(args.category || 'general').trim() || 'general';
  const scopeArg = String(args.scope || 'chat')
    .trim()
    .toLowerCase();
  const scope = scopeArg === 'global' ? 'global' : gid;
  const params = { content, category, scope: scopeArg === 'global' ? 'global' : 'chat' };
  logger.info(`[LLM] Tool call: save_memory(category="${category}")`);
  let resultText;
  if (!content) {
    resultText = 'Memory was not saved: empty content.';
  } else if (!scope) {
    resultText = 'Memory was not saved: this turn has no chat scope.';
  } else if (/(api[_ -]?key|password|secret|token|credential)/i.test(content)) {
    resultText = 'Memory was not saved: sensitive credentials must not be stored.';
  } else {
    const memory = saveAgentMemory(scope, content, {
      category,
      createdBy: chatKey || gid || 'bot'
    });
    resultText = memory
      ? `Saved memory #${memory.id}: [${memory.scope}/${memory.category}] ${memory.content}`
      : 'Memory was not saved.';
  }
  persistToolResult(gid, 'save_memory', resultText, params);
  return { role: 'tool', name: 'save_memory', content: resultText, params };
}

async function searchMemoryTool(args, { gid }) {
  const query = String(args.query || '').trim();
  const category = String(args.category || '').trim();
  const limit = parseInt(args.limit, 10) || 6;
  const params = { query: query || undefined, category: category || undefined, limit };
  logger.info(`[LLM] Tool call: search_memory(${JSON.stringify(params)})`);
  const rows = gid
    ? searchAgentMemories(gid, query, { category: category || undefined, limit })
    : [];
  const content = formatMemoryRows(rows);
  persistToolResult(gid, 'search_memory', content, params);
  return { role: 'tool', name: 'search_memory', content, params };
}

async function getMemoryTool(args, { gid }) {
  const id = Number(args.id);
  const params = { id };
  logger.info(`[LLM] Tool call: get_memory(${id})`);
  const memory = gid && Number.isFinite(id) ? getAgentMemory(gid, id) : null;
  const content = memory
    ? formatMemoryRows([memory])
    : `Memory #${Number.isFinite(id) ? id : 'unknown'} was not found for this chat.`;
  persistToolResult(gid, 'get_memory', content, params);
  return { role: 'tool', name: 'get_memory', content, params };
}

async function updateMemoryTool(args, { gid }) {
  const id = Number(args.id);
  const content = args.content === undefined ? undefined : String(args.content || '').trim();
  const category = args.category === undefined ? undefined : String(args.category || '').trim();
  const scopeArg =
    args.scope === undefined
      ? undefined
      : String(args.scope || 'chat')
          .trim()
          .toLowerCase();
  const scope = scopeArg === 'global' ? 'global' : gid;
  const params = {
    id,
    content,
    category,
    scope: scopeArg === undefined ? undefined : scopeArg === 'global' ? 'global' : 'chat'
  };
  logger.info(`[LLM] Tool call: update_memory(${JSON.stringify(params)})`);
  let resultText;
  if (!gid) {
    resultText = 'Memory was not updated: this turn has no chat scope.';
  } else if (!Number.isFinite(id)) {
    resultText = 'Memory was not updated: memory id is required.';
  } else if (content !== undefined && !content) {
    resultText = 'Memory was not updated: empty content.';
  } else if (
    content !== undefined &&
    /(api[_ -]?key|password|secret|token|credential)/i.test(content)
  ) {
    resultText = 'Memory was not updated: sensitive credentials must not be stored.';
  } else if (content === undefined && category === undefined && scopeArg === undefined) {
    resultText = 'Memory was not updated: provide content, category, or scope.';
  } else {
    const memory = updateAgentMemory(gid, id, {
      ...(content !== undefined ? { content } : {}),
      ...(category !== undefined ? { category } : {}),
      ...(scopeArg !== undefined ? { scope } : {})
    });
    resultText = memory
      ? `Updated memory #${memory.id}: [${memory.scope}/${memory.category}] ${memory.content}`
      : `Memory #${id} was not found for this chat.`;
  }
  persistToolResult(gid, 'update_memory', resultText, params);
  return { role: 'tool', name: 'update_memory', content: resultText, params };
}

async function deleteMemoryTool(args, { gid }) {
  const id = Number(args.id);
  const params = { id };
  logger.info(`[LLM] Tool call: delete_memory(${id})`);
  const ok = gid && Number.isFinite(id) ? deleteAgentMemory(gid, id) : false;
  const content = ok
    ? `Deleted memory #${id}.`
    : `Memory #${Number.isFinite(id) ? id : 'unknown'} was not found for this chat.`;
  persistToolResult(gid, 'delete_memory', content, params);
  return { role: 'tool', name: 'delete_memory', content, params };
}

function normalizeFactDirectionScope(scopeArg, gid) {
  const normalized = String(scopeArg || 'chat')
    .trim()
    .toLowerCase();
  return {
    scopeLabel: normalized === 'global' ? 'global' : 'chat',
    storageScope: normalized === 'global' ? 'global' : gid
  };
}

async function saveFactDirectionTool(args, { gid, chatKey }) {
  const content = String(args.content || '').trim();
  const kind = String(args.kind || 'fact')
    .trim()
    .toLowerCase();
  const { scopeLabel, storageScope } = normalizeFactDirectionScope(args.scope, gid);
  const params = { content, kind, scope: scopeLabel };
  logger.info(`[LLM] Tool call: save_fact_direction(kind="${kind}")`);
  let resultText;
  if (!content) {
    resultText = 'Fact/direction was not saved: empty content.';
  } else if (!storageScope) {
    resultText = 'Fact/direction was not saved: this turn has no chat scope.';
  } else if (looksSensitive(content)) {
    resultText = 'Fact/direction was not saved: sensitive credentials must not be stored.';
  } else {
    const row = saveAgentFactDirection(storageScope, content, {
      kind,
      createdBy: chatKey || gid || 'bot'
    });
    resultText = row
      ? `Saved fact/direction #${row.id}: [${row.scope}/${row.kind}] ${row.content}`
      : 'Fact/direction was not saved.';
  }
  persistToolResult(gid, 'save_fact_direction', resultText, params);
  return { role: 'tool', name: 'save_fact_direction', content: resultText, params };
}

async function listFactDirectionsTool(args, { gid }) {
  const includeInactive = !!args.include_inactive;
  const includeDeleted = !!args.include_deleted;
  const kind = String(args.kind || '').trim();
  const limit = parseInt(args.limit, 10) || undefined;
  const params = {
    kind: kind || undefined,
    include_inactive: includeInactive,
    include_deleted: includeDeleted,
    limit
  };
  logger.info(`[LLM] Tool call: list_fact_directions(${JSON.stringify(params)})`);
  const rows = gid
    ? listAgentFactDirections(gid, {
        kind: kind || undefined,
        includeInactive,
        includeDeleted,
        limit
      })
    : [];
  const content = formatFactDirectionRows(rows);
  persistToolResult(gid, 'list_fact_directions', content, params);
  return { role: 'tool', name: 'list_fact_directions', content, params };
}

async function getFactDirectionTool(args, { gid }) {
  const id = Number(args.id);
  const params = { id };
  logger.info(`[LLM] Tool call: get_fact_direction(${id})`);
  const row = gid && Number.isFinite(id) ? getAgentFactDirection(gid, id) : null;
  const content = row
    ? formatFactDirectionRows([row])
    : `Fact/direction #${Number.isFinite(id) ? id : 'unknown'} was not found for this chat.`;
  persistToolResult(gid, 'get_fact_direction', content, params);
  return { role: 'tool', name: 'get_fact_direction', content, params };
}

async function updateFactDirectionTool(args, { gid }) {
  const id = Number(args.id);
  const content = args.content === undefined ? undefined : String(args.content || '').trim();
  const kind = args.kind === undefined ? undefined : String(args.kind || '').trim();
  const scopeArg =
    args.scope === undefined
      ? undefined
      : String(args.scope || 'chat')
          .trim()
          .toLowerCase();
  const status =
    args.status === undefined
      ? undefined
      : String(args.status || 'active')
          .trim()
          .toLowerCase();
  const { scopeLabel, storageScope } = normalizeFactDirectionScope(scopeArg, gid);
  const params = {
    id,
    content,
    kind,
    scope: scopeArg === undefined ? undefined : scopeLabel,
    status
  };
  logger.info(`[LLM] Tool call: update_fact_direction(${JSON.stringify(params)})`);
  let resultText;
  if (!gid) {
    resultText = 'Fact/direction was not updated: this turn has no chat scope.';
  } else if (!Number.isFinite(id)) {
    resultText = 'Fact/direction was not updated: id is required.';
  } else if (content !== undefined && !content) {
    resultText = 'Fact/direction was not updated: empty content.';
  } else if (content !== undefined && looksSensitive(content)) {
    resultText = 'Fact/direction was not updated: sensitive credentials must not be stored.';
  } else if (
    content === undefined &&
    kind === undefined &&
    scopeArg === undefined &&
    status === undefined
  ) {
    resultText = 'Fact/direction was not updated: provide content, kind, scope, or status.';
  } else {
    const row = updateAgentFactDirection(gid, id, {
      ...(content !== undefined ? { content } : {}),
      ...(kind !== undefined ? { kind } : {}),
      ...(scopeArg !== undefined ? { scope: storageScope } : {}),
      ...(status !== undefined ? { status } : {})
    });
    resultText = row
      ? `Updated fact/direction #${row.id}: [${row.status}] [${row.scope}/${row.kind}] ${row.content}`
      : `Fact/direction #${id} was not found for this chat.`;
  }
  persistToolResult(gid, 'update_fact_direction', resultText, params);
  return { role: 'tool', name: 'update_fact_direction', content: resultText, params };
}

async function setFactDirectionActiveTool(args, { gid }) {
  const id = Number(args.id);
  const active = args.active !== false;
  const params = { id, active };
  logger.info(`[LLM] Tool call: set_fact_direction_active(${JSON.stringify(params)})`);
  const row = gid && Number.isFinite(id) ? setAgentFactDirectionActive(gid, id, active) : null;
  const content = row
    ? `Set fact/direction #${row.id} ${row.status}.`
    : `Fact/direction #${Number.isFinite(id) ? id : 'unknown'} was not found for this chat.`;
  persistToolResult(gid, 'set_fact_direction_active', content, params);
  return { role: 'tool', name: 'set_fact_direction_active', content, params };
}

async function deleteFactDirectionTool(args, { gid }) {
  const id = Number(args.id);
  const params = { id };
  logger.info(`[LLM] Tool call: delete_fact_direction(${id})`);
  const ok = gid && Number.isFinite(id) ? deleteAgentFactDirection(gid, id) : false;
  const content = ok
    ? `Deleted fact/direction #${id}.`
    : `Fact/direction #${Number.isFinite(id) ? id : 'unknown'} was not found for this chat.`;
  persistToolResult(gid, 'delete_fact_direction', content, params);
  return { role: 'tool', name: 'delete_fact_direction', content, params };
}

async function setSulkStateTool(args, { gid }) {
  const state = String(args.state || 'neutral')
    .trim()
    .toLowerCase();
  const reason = String(args.reason || '').trim();
  const durationMinutes = Number(args.duration_minutes || args.durationMinutes);
  const params = {
    state: state === 'sulking' ? 'sulking' : 'neutral',
    reason: reason || undefined,
    duration_minutes: Number.isFinite(durationMinutes) ? durationMinutes : undefined
  };
  logger.info(`[LLM] Tool call: set_sulk_state(${JSON.stringify(params)})`);
  let content;
  if (!gid || !gid.endsWith('@g.us')) {
    content = 'Sulking state was not updated: this turn has no group chat scope.';
  } else {
    const config = setGroupSulkState(gid, {
      state: params.state,
      reason,
      durationMinutes
    });
    content =
      config?.sulkState === 'sulking'
        ? `Sulking state updated. Internal reason: ${config.sulkReason || 'natural conversation mood'}.`
        : 'Sulking state cleared.';
  }
  persistToolResult(gid, 'set_sulk_state', content, params);
  return { role: 'tool', name: 'set_sulk_state', content, params };
}

async function listPlaybooksTool(args, { gid }) {
  logger.info('[LLM] Tool call: list_playbooks()');
  const rows = listAgentSkills();
  const content =
    rows.length > 0
      ? rows
          .map(
            (skill) =>
              `- ${skill.name}: ${skill.description}${skill.toolHints ? ` (tools: ${skill.toolHints})` : ''}`
          )
          .join('\n')
      : 'No playbooks are available.';
  persistToolResult(gid, 'list_playbooks', content, {});
  return { role: 'tool', name: 'list_playbooks', content, params: {} };
}

async function getPlaybookTool(args, { gid }) {
  const playbookName = String(args.name || '').trim();
  const params = { name: playbookName };
  logger.info(`[LLM] Tool call: get_playbook("${playbookName}")`);
  const skill = getAgentSkill(playbookName);
  const content = skill
    ? `${skill.name}: ${skill.description}\nInstructions: ${skill.instructions}${skill.toolHints ? `\nTools: ${skill.toolHints}` : ''}`
    : `No playbook found named "${playbookName}".`;
  persistToolResult(gid, 'get_playbook', content, params);
  return { role: 'tool', name: 'get_playbook', content, params };
}

async function savePlaybookTool(args, { gid }) {
  const playbookName = String(args.name || '').trim();
  const description = clampPlaybookText(args.description, 500);
  const instructions = clampPlaybookText(args.instructions, 4000);
  const toolHints = clampPlaybookText(args.toolHints, 500);
  const enabled = args.enabled !== false;
  const params = {
    name: playbookName,
    description,
    instructions,
    toolHints: toolHints || undefined,
    enabled
  };
  logger.info(`[LLM] Tool call: save_playbook("${playbookName}")`);
  let content;
  if (!playbookName || !description || !instructions) {
    content = 'Playbook was not saved: name, description, and instructions are required.';
  } else if (looksSensitive(`${playbookName}\n${description}\n${instructions}\n${toolHints}`)) {
    content = 'Playbook was not saved: it appears to include secrets or credentials.';
  } else {
    const skill = upsertAgentSkill({
      name: playbookName,
      description,
      instructions,
      toolHints,
      scope: 'global',
      enabled
    });
    content = skill
      ? `Saved playbook ${skill.name}: ${skill.description}${skill.enabled ? '' : ' (disabled)'}`
      : 'Playbook was not saved.';
  }
  persistToolResult(gid, 'save_playbook', content, params);
  return { role: 'tool', name: 'save_playbook', content, params };
}

async function setPlaybookEnabledTool(args, { gid }) {
  const playbookName = String(args.name || '').trim();
  const enabled = !!args.enabled;
  const params = { name: playbookName, enabled };
  logger.info(`[LLM] Tool call: set_playbook_enabled("${playbookName}", ${enabled})`);
  const skill = setAgentSkillEnabled(playbookName, enabled);
  const content = skill
    ? `${skill.name} is now ${skill.enabled ? 'enabled' : 'disabled'}.`
    : `No playbook found named "${playbookName}".`;
  persistToolResult(gid, 'set_playbook_enabled', content, params);
  return { role: 'tool', name: 'set_playbook_enabled', content, params };
}

function bakuDateParts(ms) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Baku',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(new Date(ms));
  const value = (type) => Number(parts.find((part) => part.type === type)?.value);
  return {
    year: value('year'),
    month: value('month'),
    day: value('day'),
    hour: value('hour'),
    minute: value('minute')
  };
}

function bakuOffsetMinutesAt(utcMs) {
  const parts = bakuDateParts(utcMs);
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
  return Math.round((asUtc - utcMs) / 60000);
}

function bakuLocalDateTimeToMs(parts) {
  const guess = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
  return guess - bakuOffsetMinutesAt(guess) * 60 * 1000;
}

function latestUserScheduleContext(contextMessages = []) {
  for (let i = contextMessages.length - 1; i >= 0; i--) {
    const message = contextMessages[i] || {};
    if (['bot', 'tool', 'tool-result'].includes(message.role || message.sender)) continue;
    const text = String(message.text || '').trim();
    if (!text) continue;
    const rawTs = Number(message.timestamp);
    const timestamp = Number.isFinite(rawTs)
      ? rawTs > 1000000000000
        ? rawTs
        : rawTs * 1000
      : Date.now();
    return { text, timestamp };
  }
  return { text: '', timestamp: Date.now() };
}

function parseBakuLocalTime(text, referenceMs) {
  const source = String(text || '');
  const clockMatch =
    source.match(/(?:^|[^\d])([01]?\d|2[0-3])\s*[:.]\s*([0-5]\d)\s*(?:d[aeə]|da|də)?/i) ||
    source.match(/(?:^|[^\d])([01]?\d|2[0-3])\s*(?:d[aeə]|da|də)\b/i);
  if (!clockMatch) return null;
  const hour = Number(clockMatch[1]);
  const minute = clockMatch[2] === undefined ? 0 : Number(clockMatch[2]);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null;
  const base = bakuDateParts(referenceMs);
  const lower = source.toLowerCase();
  let candidate = bakuLocalDateTimeToMs({ ...base, hour, minute });
  if (/\b(tomorrow|sabah)\b/i.test(lower)) {
    candidate += 24 * 60 * 60 * 1000;
  } else if (candidate <= referenceMs) {
    candidate += 24 * 60 * 60 * 1000;
  }
  return candidate;
}

function resolveScheduledFireAt(args, contextMessages, now) {
  const delaySeconds = Number(args.delay_seconds);
  const explicitFireAt = Number(args.fire_at);
  const context = latestUserScheduleContext(contextMessages);
  const timeText = String(
    args.time_text || args.scheduled_for || args.when || context.text || ''
  ).trim();
  const parsedLocalTime = parseBakuLocalTime(timeText, context.timestamp || now);
  if (parsedLocalTime && parsedLocalTime > now) return parsedLocalTime;
  if (Number.isFinite(delaySeconds) && delaySeconds > 0) return now + delaySeconds * 1000;
  if (Number.isFinite(explicitFireAt) && explicitFireAt > now) return explicitFireAt;
  return Number.isFinite(explicitFireAt) && explicitFireAt > 0 ? explicitFireAt : null;
}

function resolveRecurrenceIntervalSeconds(args = {}) {
  const explicit = Number(
    args.interval_seconds ||
      args.recurrence_interval_seconds ||
      args.every_seconds ||
      args.repeat_every_seconds
  );
  if (Number.isFinite(explicit) && explicit > 0) return Math.trunc(explicit);
  const minutes = Number(args.interval_minutes || args.every_minutes || args.repeat_every_minutes);
  if (Number.isFinite(minutes) && minutes > 0) return Math.trunc(minutes * 60);
  const hours = Number(args.interval_hours || args.every_hours || args.repeat_every_hours);
  if (Number.isFinite(hours) && hours > 0) return Math.trunc(hours * 60 * 60);
  const days = Number(args.interval_days || args.every_days || args.repeat_every_days);
  if (Number.isFinite(days) && days > 0) return Math.trunc(days * 24 * 60 * 60);
  const frequency = String(args.frequency || args.repeat || args.recurrence || '')
    .trim()
    .toLowerCase();
  if (['hourly', 'hour', 'every_hour'].includes(frequency)) return 60 * 60;
  if (['daily', 'day', 'every_day'].includes(frequency)) return 24 * 60 * 60;
  if (['weekly', 'week', 'every_week'].includes(frequency)) return 7 * 24 * 60 * 60;
  return null;
}

function formatIntervalSeconds(seconds) {
  const value = Number(seconds);
  if (!Number.isFinite(value) || value <= 0) return 'custom interval';
  if (value % (7 * 24 * 60 * 60) === 0) return `${value / (7 * 24 * 60 * 60)} week(s)`;
  if (value % (24 * 60 * 60) === 0) return `${value / (24 * 60 * 60)} day(s)`;
  if (value % (60 * 60) === 0) return `${value / (60 * 60)} hour(s)`;
  if (value % 60 === 0) return `${value / 60} minute(s)`;
  return `${value} second(s)`;
}

async function createScheduledMessageTool(args, { gid, contextMessages }) {
  const message = String(args.message || '').trim();
  const delaySeconds = Number(args.delay_seconds);
  const now = Date.now();
  const fireAt = resolveScheduledFireAt(args, contextMessages, now);
  const type = ['reminder', 'message'].includes(args.type) ? args.type : 'reminder';
  const params = {
    message,
    delay_seconds: Number.isFinite(delaySeconds) ? delaySeconds : undefined,
    fire_at: fireAt || undefined,
    time_text: args.time_text || undefined,
    type
  };
  logger.info(`[LLM] Tool call: create_scheduled_message(type="${type}")`);
  let content;
  if (!gid) {
    content = 'Scheduled job was not created: this turn has no chat id.';
  } else if (!message) {
    content = 'Scheduled job was not created: empty message.';
  } else if (!fireAt) {
    content = 'Scheduled job was not created: no valid delay_seconds or fire_at timestamp.';
  } else if (fireAt <= now) {
    content = `Scheduled job was not created: fire_at must be in the future. Received ${formatLocalTime(fireAt)} Asia/Baku.`;
  } else {
    const job = createScheduledJob(gid, type, message, fireAt);
    content = job
      ? `Scheduled ${job.type} #${job.id} for ${formatLocalTime(job.fireAt)} Asia/Baku: ${job.message}`
      : 'Scheduled job was not created.';
  }
  persistToolResult(gid, 'create_scheduled_message', content, params);
  return { role: 'tool', name: 'create_scheduled_message', content, params };
}

async function createScheduledTaskTool(args, { gid, contextMessages }) {
  const instruction = String(args.instruction || args.task || args.message || '').trim();
  const delaySeconds = Number(args.delay_seconds);
  const now = Date.now();
  const fireAt = resolveScheduledFireAt(args, contextMessages, now);
  const params = {
    instruction,
    delay_seconds: Number.isFinite(delaySeconds) ? delaySeconds : undefined,
    fire_at: fireAt || undefined,
    time_text: args.time_text || undefined
  };
  logger.info('[LLM] Tool call: create_scheduled_task()');
  let content;
  if (!gid) {
    content = 'Scheduled task was not created: this turn has no chat id.';
  } else if (!instruction) {
    content = 'Scheduled task was not created: empty instruction.';
  } else if (!fireAt) {
    content = 'Scheduled task was not created: no valid delay_seconds or fire_at timestamp.';
  } else if (fireAt <= now) {
    content = `Scheduled task was not created: fire_at must be in the future. Received ${formatLocalTime(fireAt)} Asia/Baku.`;
  } else {
    const job = createScheduledJob(gid, 'task', instruction, fireAt);
    content = job
      ? `Scheduled task #${job.id} for ${formatLocalTime(job.fireAt)} Asia/Baku: ${job.message}`
      : 'Scheduled task was not created.';
  }
  persistToolResult(gid, 'create_scheduled_task', content, params);
  return { role: 'tool', name: 'create_scheduled_task', content, params };
}

async function createRecurringTaskTool(args, { gid, contextMessages }) {
  const instruction = String(args.instruction || args.task || args.message || '').trim();
  const intervalSeconds = resolveRecurrenceIntervalSeconds(args);
  const repeatLimit = Number(args.repeat_limit || args.recurrence_limit || args.count);
  const repeatUntil = Number(args.repeat_until || args.recurrence_until);
  const delaySeconds = Number(args.delay_seconds);
  const now = Date.now();
  const weekdaysOnly = args.weekdays_only === true;
  const rawFireAt = resolveScheduledFireAt(args, contextMessages, now);
  const fireAt = rawFireAt && weekdaysOnly ? skipWeekend(rawFireAt) : rawFireAt;
  const params = {
    instruction,
    weekdays_only: weekdaysOnly || undefined,
    frequency: args.frequency || undefined,
    interval_seconds: intervalSeconds || undefined,
    delay_seconds: Number.isFinite(delaySeconds) ? delaySeconds : undefined,
    fire_at: fireAt || undefined,
    time_text: args.time_text || undefined,
    repeat_limit: Number.isFinite(repeatLimit) ? repeatLimit : undefined,
    repeat_until: Number.isFinite(repeatUntil) ? repeatUntil : undefined
  };
  logger.info('[LLM] Tool call: create_recurring_task()');
  let content;
  if (!gid) {
    content = 'Recurring task was not created: this turn has no chat id.';
  } else if (!instruction) {
    content = 'Recurring task was not created: empty instruction.';
  } else if (!fireAt) {
    content = 'Recurring task was not created: no valid delay_seconds or fire_at timestamp.';
  } else if (fireAt <= now) {
    content = `Recurring task was not created: fire_at must be in the future. Received ${formatLocalTime(fireAt)} Asia/Baku.`;
  } else if (!intervalSeconds || intervalSeconds < 60) {
    content = 'Recurring task was not created: interval_seconds must be at least 60.';
  } else if (Number.isFinite(repeatUntil) && repeatUntil > 0 && repeatUntil <= fireAt) {
    content = 'Recurring task was not created: repeat_until must be after the first run.';
  } else {
    const job = createScheduledJob(gid, 'recurring_task', instruction, fireAt, '', {
      recurrenceIntervalSeconds: intervalSeconds,
      recurrenceLimit: Number.isFinite(repeatLimit) && repeatLimit > 0 ? repeatLimit : null,
      recurrenceUntil: Number.isFinite(repeatUntil) && repeatUntil > 0 ? repeatUntil : null,
      weekdaysOnly
    });
    content = job
      ? `Scheduled recurring task #${job.id} for ${formatLocalTime(job.fireAt)} Asia/Baku, every ${formatIntervalSeconds(intervalSeconds)}${weekdaysOnly ? ', Monday-Friday only' : ''}: ${job.message}`
      : 'Recurring task was not created.';
  }
  persistToolResult(gid, 'create_recurring_task', content, params);
  return { role: 'tool', name: 'create_recurring_task', content, params };
}

async function rescheduleScheduledJobTool(args, { gid, contextMessages }) {
  const id = Number(args.id || args.job_id);
  const message =
    args.instruction === undefined && args.message === undefined
      ? undefined
      : String(args.instruction || args.message || '').trim();
  const delaySeconds = Number(args.delay_seconds);
  const now = Date.now();
  const fireAt = resolveScheduledFireAt(args, contextMessages, now);
  const params = {
    id,
    instruction: message || undefined,
    delay_seconds: Number.isFinite(delaySeconds) ? delaySeconds : undefined,
    fire_at: fireAt || undefined,
    time_text: args.time_text || undefined
  };
  logger.info(`[LLM] Tool call: reschedule_scheduled_job(${id})`);
  let content;
  if (!gid) {
    content = 'Scheduled job was not rescheduled: this turn has no chat id.';
  } else if (!Number.isFinite(id)) {
    content = 'Scheduled job was not rescheduled: job id is required.';
  } else if (!fireAt) {
    content = 'Scheduled job was not rescheduled: no valid delay_seconds or fire_at timestamp.';
  } else if (fireAt <= now) {
    content = `Scheduled job was not rescheduled: fire_at must be in the future. Received ${formatLocalTime(fireAt)} Asia/Baku.`;
  } else {
    const job = rescheduleScheduledJob(id, gid, {
      fireAt,
      ...(message !== undefined ? { message } : {})
    });
    content = job
      ? `Rescheduled ${job.type} #${job.id} for ${formatLocalTime(job.fireAt)} Asia/Baku: ${job.message}`
      : `Scheduled job #${id} was not found as a pending job for this chat.`;
  }
  persistToolResult(gid, 'reschedule_scheduled_job', content, params);
  return { role: 'tool', name: 'reschedule_scheduled_job', content, params };
}

async function listScheduledJobsTool(args, { gid }) {
  const status = String(args.status || 'pending').trim() || 'pending';
  const limit = parseInt(args.limit, 10) || 20;
  const params = { status, limit };
  logger.info(`[LLM] Tool call: list_scheduled_jobs(${JSON.stringify(params)})`);
  const rows = gid ? listScheduledJobs(gid, { status, limit }) : [];
  const content = gid
    ? formatScheduledRows(rows)
    : 'Scheduled jobs are unavailable because this turn has no chat id.';
  persistToolResult(gid, 'list_scheduled_jobs', content, params);
  return { role: 'tool', name: 'list_scheduled_jobs', content, params };
}

async function createProductWatchTool(args, { gid }) {
  const target = String(args.target || '').trim();
  const label = String(args.label || target).trim();
  const frequencyMinutes = Number(args.frequency_minutes) || 60;
  const targetPrice = Number(args.target_price);
  const condition = {};
  if (Number.isFinite(targetPrice)) condition.targetPrice = targetPrice;
  condition.priceDirection = args.price_direction === 'above' ? 'above' : 'below';
  if (args.stock_status) condition.stockStatus = String(args.stock_status);
  const params = { target, label, frequency_minutes: frequencyMinutes, condition };
  logger.info(`[LLM] Tool call: create_product_watch("${target}")`);
  let content;
  if (!gid) {
    content = 'Product watch was not created: this turn has no chat id.';
  } else if (!target) {
    content = 'Product watch was not created: target is required.';
  } else {
    const watch = createWatcher({
      chatKey: gid,
      type: 'product',
      label,
      target,
      condition,
      frequencyMinutes
    });
    content = watch
      ? `Created product watch #${watch.id}: ${watch.label}; ${formatWatchCondition(watch.condition)}; every ${watch.frequencyMinutes} minutes.`
      : 'Product watch was not created.';
  }
  persistToolResult(gid, 'create_product_watch', content, params);
  return { role: 'tool', name: 'create_product_watch', content, params };
}

async function createMarketWatchTool(args, { gid }) {
  const symbol = String(args.symbol || '')
    .trim()
    .toUpperCase();
  const label = String(args.label || symbol).trim();
  const frequencyMinutes = Number(args.frequency_minutes) || 30;
  const targetPrice = Number(args.target_price);
  const changePercentAbs = Number(args.change_percent_abs);
  const condition = {};
  if (Number.isFinite(targetPrice)) condition.targetPrice = targetPrice;
  condition.priceDirection = args.price_direction === 'below' ? 'below' : 'above';
  if (Number.isFinite(changePercentAbs)) condition.changePercentAbs = changePercentAbs;
  const normalizedCondition = normalizeWatchCondition('market', condition);
  const params = {
    symbol,
    label,
    frequency_minutes: frequencyMinutes,
    condition: normalizedCondition
  };
  logger.info(`[LLM] Tool call: create_market_watch("${symbol}")`);
  let content;
  if (!gid) {
    content = 'Market watch was not created: this turn has no chat id.';
  } else if (!symbol) {
    content = 'Market watch was not created: symbol is required.';
  } else {
    const watch = createWatcher({
      chatKey: gid,
      type: 'market',
      label,
      target: symbol,
      condition: normalizedCondition,
      frequencyMinutes
    });
    content = watch
      ? `Created market watch #${watch.id}: ${watch.label}; ${formatWatchCondition(watch.condition)}; every ${watch.frequencyMinutes} minutes.`
      : 'Market watch was not created.';
  }
  persistToolResult(gid, 'create_market_watch', content, params);
  return { role: 'tool', name: 'create_market_watch', content, params };
}

async function listWatchesTool(args, { gid }) {
  const type = String(args.type || 'all').trim() || 'all';
  const status = String(args.status || 'active').trim() || 'active';
  const limit = parseInt(args.limit, 10) || 20;
  const params = { type, status, limit };
  logger.info(`[LLM] Tool call: list_watches(${JSON.stringify(params)})`);
  const rows = gid ? listWatchers(gid, { type, status, limit }) : [];
  const content = gid
    ? formatWatcherRows(rows)
    : 'Watches are unavailable because this turn has no chat id.';
  persistToolResult(gid, 'list_watches', content, params);
  return { role: 'tool', name: 'list_watches', content, params };
}

async function deleteWatchTool(args, { gid }) {
  const id = Number(args.id);
  const params = { id };
  logger.info(`[LLM] Tool call: delete_watch(${id})`);
  const ok = gid && Number.isFinite(id) ? setWatcherStatus(id, 'cancelled', gid) : false;
  const content = ok
    ? `Cancelled watch #${id}.`
    : `Watch #${Number.isFinite(id) ? id : 'unknown'} was not cancelled.`;
  persistToolResult(gid, 'delete_watch', content, params);
  return { role: 'tool', name: 'delete_watch', content, params };
}

async function checkWatchNowTool(args, { gid }) {
  const id = Number(args.id);
  const params = { id };
  logger.info(`[LLM] Tool call: check_watch_now(${id})`);
  let content;
  const watcher = Number.isFinite(id) ? getWatcher(id) : null;
  if (!gid) {
    content = 'Watch check is unavailable because this turn has no chat id.';
  } else if (!watcher || watcher.chatKey !== gid) {
    content = `Watch #${Number.isFinite(id) ? id : 'unknown'} was not found for this chat.`;
  } else {
    const result = await runWatchCheck(watcher);
    content =
      `${summarizeObservation(watcher, result.observation)}\n` +
      `Alert condition: ${result.outcome.matched ? result.outcome.reason : 'not matched'}`;
  }
  persistToolResult(gid, 'check_watch_now', content, params);
  return { role: 'tool', name: 'check_watch_now', content, params };
}

async function getWatchHistoryTool(args, { gid }) {
  const id = Number(args.id);
  const limit = parseInt(args.limit, 10) || 10;
  const params = { id, limit };
  logger.info(`[LLM] Tool call: get_watch_history(${id})`);
  let content;
  const watcher = Number.isFinite(id) ? getWatcher(id) : null;
  if (!gid) {
    content = 'Watch history is unavailable because this turn has no chat id.';
  } else if (!watcher || watcher.chatKey !== gid) {
    content = `Watch #${Number.isFinite(id) ? id : 'unknown'} was not found for this chat.`;
  } else {
    content = formatObservationRows(listWatchObservations(id, limit));
  }
  persistToolResult(gid, 'get_watch_history', content, params);
  return { role: 'tool', name: 'get_watch_history', content, params };
}

async function predictWatchTool(args, { gid }) {
  const id = Number(args.id);
  const params = { id };
  logger.info(`[LLM] Tool call: predict_watch(${id})`);
  let content;
  const watcher = Number.isFinite(id) ? getWatcher(id) : null;
  if (!gid) {
    content = 'Watch prediction is unavailable because this turn has no chat id.';
  } else if (!watcher || watcher.chatKey !== gid) {
    content = `Watch #${Number.isFinite(id) ? id : 'unknown'} was not found for this chat.`;
  } else {
    const observations = listWatchObservations(id, 20);
    content = predictFromObservations(watcher, observations);
  }
  persistToolResult(gid, 'predict_watch', content, params);
  return { role: 'tool', name: 'predict_watch', content, params };
}

async function getTokenUsageTool(args, { gid }) {
  const scope = String(args.scope || 'current_chat').trim();
  const provider = String(args.provider || '').trim();
  const sinceHours = Number(args.since_hours);
  const since =
    Number.isFinite(sinceHours) && sinceHours > 0
      ? Date.now() - sinceHours * 60 * 60 * 1000
      : undefined;
  const params = {
    scope,
    provider: provider || undefined,
    since_hours: Number.isFinite(sinceHours) ? sinceHours : undefined
  };
  logger.info(`[LLM] Tool call: get_token_usage(${JSON.stringify(params)})`);
  const rows = getTokenUsageSummary({
    gid: scope === 'global' ? null : gid,
    provider: provider || undefined,
    since
  });
  const content = formatTokenUsageRows(rows);
  persistToolResult(gid, 'get_token_usage', content, params);
  return { role: 'tool', name: 'get_token_usage', content, params };
}

async function discoverProjectsTool(args, { gid }) {
  const dir = String(args.path || '').trim();
  const params = { path: dir };
  logger.info(`[LLM] Tool call: discover_projects(path="${dir}")`);
  let content;
  if (!dir) {
    content = 'A directory path is required.';
  } else {
    try {
      const projects = await reasonixService.discoverProjects(dir);
      if (projects.length === 0) {
        content = `No git repos found in ${dir}.`;
      } else {
        const lines = projects.map((p, i) => `${i + 1}. ${p.name} — ${p.path} (${p.branch})`);
        content = `Found ${projects.length} project(s) in ${dir}:\n${lines.join('\n')}`;
      }
    } catch (err) {
      content = `Discovery failed: ${err.message}`;
    }
  }
  persistToolResult(gid, 'discover_projects', content, params);
  return { role: 'tool', name: 'discover_projects', content, params };
}

async function listProjectsTool(args, { gid }) {
  logger.info('[LLM] Tool call: list_projects()');
  const projects = await reasonixService.listProjects();
  let content;
  if (projects.length === 0) {
    content =
      'No projects registered. Use discover_projects to scan a directory, or set REASONIX_WORKSPACE in .env.';
  } else {
    const lines = projects.map((p, i) => `${i + 1}. ${p.name} — ${p.path} (${p.branch})`);
    content = `Available Reasonix projects:\n${lines.join('\n')}`;
  }
  persistToolResult(gid, 'list_projects', content, {});
  return { role: 'tool', name: 'list_projects', content, params: {} };
}

async function runReasonixTool(args, { gid }) {
  const project = String(args.project || '').trim();
  const task = String(args.task || '').trim();
  const params = { project, task };
  logger.info(
    `[LLM] Tool call: run_reasonix(project="${project}", task="${task.substring(0, 80)}")`
  );
  let content;
  if (!project || !task) {
    content = 'Both project and task are required.';
  } else {
    try {
      const result = await reasonixService.callReasonix(project, task, { gid });
      content = `Reasonix session #${result.id} started on "${result.project}". The bot will send the result to the chat when it completes.`;
    } catch (err) {
      logger.error(`[REASONIX] run_reasonix failed: ${err.message}`);
      content = `Failed to start Reasonix: ${err.message}`;
    }
  }
  persistToolResult(gid, 'run_reasonix', content, params);
  return { role: 'tool', name: 'run_reasonix', content, params };
}

async function getReasonixResultTool(args, { gid }) {
  const sessionId = Number(args.session_id);
  const params = { session_id: sessionId };
  logger.info(`[LLM] Tool call: get_reasonix_result(session_id=${sessionId})`);
  let content;
  if (!Number.isFinite(sessionId)) {
    content = 'A valid session_id is required.';
  } else {
    try {
      const session = await reasonixService.getReasonixSession(sessionId);
      if (!session) {
        content = `Session #${sessionId} not found.`;
      } else {
        const lines = [`Session #${session.id}: ${session.status}`];
        lines.push(`Project: ${session.project}`);
        lines.push(`Task: ${session.task}`);
        if (session.completedAt) {
          const elapsed = Math.round((session.completedAt - session.createdAt) / 1000);
          lines.push(`Completed in ${elapsed}s`);
        }
        if (session.error) {
          lines.push(`Error: ${session.error}`);
        }
        if (session.result) {
          lines.push(`\nOutput:\n${session.result}`);
        }
        if (session.diff) {
          lines.push(`\nDiff:\n${session.diff}`);
        }
        if (session.commitMessage) {
          lines.push(`\nCommitted: ${session.commitMessage}`);
        }
        content = lines.join('\n');
      }
    } catch (err) {
      content = `Error: ${err.message}`;
    }
  }
  persistToolResult(gid, 'get_reasonix_result', content, params);
  return { role: 'tool', name: 'get_reasonix_result', content, params };
}

async function approveReasonixTool(args, { gid }) {
  const sessionId = Number(args.session_id);
  const message = String(args.message || '').trim() || undefined;
  const params = { session_id: sessionId, message };
  logger.info(`[LLM] Tool call: approve_reasonix(session_id=${sessionId})`);
  let content;
  if (!Number.isFinite(sessionId)) {
    content = 'A valid session_id is required.';
  } else {
    try {
      const session = await reasonixService.approveReasonix(sessionId, message);
      content = `Session #${session.id} approved and committed.\nCommit: ${session.commitMessage}`;
    } catch (err) {
      content = `Failed to approve session: ${err.message}`;
    }
  }
  persistToolResult(gid, 'approve_reasonix', content, params);
  return { role: 'tool', name: 'approve_reasonix', content, params };
}

module.exports = {
  createBuiltinToolHandlers
};
