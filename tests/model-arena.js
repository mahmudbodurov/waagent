const http = require('http');

const OLLAMA_CHAT_URL = process.env.OLLAMA_CHAT_URL || 'http://localhost:11434/api/chat';

const MODELS = ['qwen3-next:80b-cloud', 'gemma4:31b-cloud', 'gpt-oss:20b-cloud'];

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'get_weather',
      description: 'Get current weather for a city.',
      parameters: {
        type: 'object',
        properties: {
          city: {
            type: 'string',
            description: 'City name, optionally with country.'
          }
        },
        required: ['city']
      }
    }
  }
];

const SMART_TESTS = [
  {
    name: 'arithmetic',
    prompt: 'Return only JSON like {"answer":"..."}: What is 17 * 23?',
    accepts: [/["']?answer["']?\s*:\s*["']391["']/i, /\b391\b/]
  },
  {
    name: 'logic',
    prompt:
      'Return only JSON like {"answer":"..."}: Aygun is older than Leyla. Leyla is older than Nigar. Who is youngest?',
    accepts: [/["']?answer["']?\s*:\s*["']nigar["']/i, /\bnigar\b/i]
  },
  {
    name: 'instruction',
    prompt: 'Return exactly this JSON and nothing else: {"answer":"wpbot"}',
    accepts: [/^\s*\{\s*"answer"\s*:\s*"wpbot"\s*\}\s*$/]
  },
  {
    name: 'azeri',
    prompt:
      'Azərbaycan dilində, maksimum 12 sözlə cavab ver: istifadəçi "adları de" deyirsə nə etməlisən?',
    accepts: [/[əğıöşüç]/i, /\bad/i]
  }
];

function postJson(url, body) {
  const payload = JSON.stringify(body);
  const startedAt = process.hrtime.bigint();

  return new Promise((resolve, reject) => {
    const req = http.request(
      url.replace('https://', 'http://'),
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload)
        }
      },
      async (res) => {
        let data = '';
        for await (const chunk of res) data += chunk;
        const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1e6;

        if (res.statusCode >= 400) {
          reject(new Error(`HTTP ${res.statusCode} after ${Math.round(elapsedMs)}ms: ${data}`));
          return;
        }

        try {
          resolve({ json: JSON.parse(data), elapsedMs });
        } catch (err) {
          reject(new Error(`Invalid JSON after ${Math.round(elapsedMs)}ms: ${err.message}`));
        }
      }
    );
    req.on('error', reject);
    req.setTimeout(120000, () => {
      req.destroy(new Error('Request timed out after 120s'));
    });
    req.write(payload);
    req.end();
  });
}

function messageText(json) {
  return (json.message?.content || json.response || '').trim();
}

function approxTokensPerSecond(text, elapsedMs) {
  const approxTokens = Math.max(1, Math.round((text || '').length / 4));
  return approxTokens / (elapsedMs / 1000);
}

function scoreSmartAnswer(test, text) {
  return test.accepts.some((pattern) => pattern.test(text)) ? 1 : 0;
}

async function runSpeedTest(model) {
  const { json, elapsedMs } = await postJson(OLLAMA_CHAT_URL, {
    model,
    messages: [
      {
        role: 'user',
        content:
          'In Azerbaijani, answer in one short sentence: give three brand name ideas for a friendly WhatsApp bot.'
      }
    ],
    stream: false,
    options: { temperature: 0.2, num_predict: 80 }
  });
  const text = messageText(json);
  return {
    elapsedMs,
    approxTokensPerSecond: approxTokensPerSecond(text, elapsedMs),
    text
  };
}

async function runSmartTests(model) {
  const results = [];
  for (const test of SMART_TESTS) {
    const { json, elapsedMs } = await postJson(OLLAMA_CHAT_URL, {
      model,
      messages: [{ role: 'user', content: test.prompt }],
      stream: false,
      options: { temperature: 0, num_predict: 80 }
    });
    const text = messageText(json);
    results.push({
      name: test.name,
      elapsedMs,
      passed: scoreSmartAnswer(test, text),
      text
    });
  }
  return results;
}

async function runToolTest(model) {
  const { json, elapsedMs } = await postJson(OLLAMA_CHAT_URL, {
    model,
    messages: [
      {
        role: 'user',
        content:
          'Use the get_weather tool to check the weather in Baku, Azerbaijan. Do not answer from memory.'
      }
    ],
    tools: TOOLS,
    stream: false,
    options: { temperature: 0, num_predict: 80 }
  });
  const toolCalls = json.message?.tool_calls || [];
  const names = toolCalls.map((call) => call.function?.name).filter(Boolean);
  return {
    elapsedMs,
    passed: names.includes('get_weather') ? 1 : 0,
    names,
    text: messageText(json)
  };
}

function rankBy(results, selector, direction = 'desc') {
  return [...results].sort((a, b) => {
    const left = selector(a);
    const right = selector(b);
    return direction === 'asc' ? left - right : right - left;
  });
}

function errorMessage(err) {
  if (!err) return 'Unknown error';
  if (Array.isArray(err.errors) && err.errors.length > 0) {
    return err.errors.map(errorMessage).join('; ');
  }
  if (err.code || err.address || err.port) {
    return [err.code, err.address, err.port].filter(Boolean).join(' ');
  }
  if (err.message) return err.message;
  return String(err);
}

function formatMs(ms) {
  return `${Math.round(ms)}ms`;
}

function tableCell(value) {
  return String(value || '')
    .replace(/\n/g, ' ')
    .replace(/\|/g, '\\|');
}

function printResults(results) {
  console.log('\n# Model Arena Results\n');
  console.log(`Ollama endpoint: ${OLLAMA_CHAT_URL}`);
  console.log(`Run time: ${new Date().toISOString()}\n`);

  console.log('## Overall\n');
  console.log('| Rank | Model | Smart score | Tool call | Speed test | Approx tok/s | Error |');
  console.log('|---:|---|---:|---:|---:|---:|---|');
  rankBy(results, (r) =>
    r.error ? -1 : r.smartScore * 1000 + r.toolScore * 100 + (r.speed?.approxTokensPerSecond || 0)
  ).forEach((r, index) => {
    console.log(
      `| ${index + 1} | ${r.model} | ${r.smartScore ?? 0}/${SMART_TESTS.length} | ${r.toolScore ?? 0}/1 | ${
        r.speed ? formatMs(r.speed.elapsedMs) : '-'
      } | ${r.speed ? r.speed.approxTokensPerSecond.toFixed(1) : '-'} | ${tableCell(r.error)} |`
    );
  });

  console.log('\n## Fastest\n');
  rankBy(
    results.filter((r) => !r.error),
    (r) => r.speed.elapsedMs,
    'asc'
  ).forEach((r, index) => {
    console.log(
      `${index + 1}. ${r.model} - ${formatMs(r.speed.elapsedMs)} (${r.speed.approxTokensPerSecond.toFixed(1)} approx tok/s)`
    );
  });

  console.log('\n## Smartest\n');
  rankBy(
    results.filter((r) => !r.error),
    (r) => r.smartScore
  ).forEach((r, index) => {
    console.log(`${index + 1}. ${r.model} - ${r.smartScore}/${SMART_TESTS.length}`);
  });

  console.log('\n## Tool Calling\n');
  rankBy(
    results.filter((r) => !r.error),
    (r) => r.toolScore
  ).forEach((r, index) => {
    const names = r.tool.names.length ? r.tool.names.join(', ') : 'none';
    console.log(`${index + 1}. ${r.model} - ${r.toolScore}/1 (${names})`);
  });

  console.log('\n## Samples\n');
  for (const r of results) {
    if (r.error) continue;
    console.log(`\n### ${r.model}`);
    console.log(`Speed sample: ${r.speed.text.replace(/\n/g, ' ').slice(0, 300)}`);
    console.log(`Tool result: ${r.tool.names.join(', ') || r.tool.text || 'none'}`);
    for (const test of r.smart) {
      console.log(
        `- ${test.name}: ${test.passed ? 'pass' : 'fail'} (${formatMs(test.elapsedMs)}) ${test.text.replace(/\n/g, ' ').slice(0, 160)}`
      );
    }
  }
}

async function main() {
  const results = [];
  for (const model of MODELS) {
    process.stderr.write(`Testing ${model}...\n`);
    try {
      const speed = await runSpeedTest(model);
      const smart = await runSmartTests(model);
      const tool = await runToolTest(model);
      results.push({
        model,
        speed,
        smart,
        smartScore: smart.reduce((sum, result) => sum + result.passed, 0),
        tool,
        toolScore: tool.passed
      });
    } catch (err) {
      const message = errorMessage(err);
      results.push({ model, error: message });
      process.stderr.write(`Failed ${model}: ${message}\n`);
    }
  }
  printResults(results);

  if (results.every((result) => result.error)) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
