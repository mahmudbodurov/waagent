const fs = require('node:fs');
const path = require('node:path');

function envFilePath() {
  return process.env.ENV_FILE_PATH || path.resolve(process.cwd(), '.env');
}

function formatEnvValue(value) {
  const text = String(value);
  if (/[\r\n]/.test(text)) throw new Error('Values cannot contain line breaks');
  if (/^[^\s#'"\\`$]*$/.test(text)) return text;
  if (!text.includes("'")) return `'${text}'`;
  if (!text.includes('"')) return `"${text}"`;
  throw new Error('Values cannot contain both single and double quotes');
}

function setEnvLine(text, key, value) {
  const line = `${key}=${formatEnvValue(value)}`;
  const re = new RegExp(`^\\s*#?\\s*${key}\\s*=.*$`, 'm');
  // Function replacement: a "$" in the value must not be treated as a pattern.
  if (re.test(text)) return text.replace(re, () => line);
  return `${text.replace(/\n*$/, '\n')}${line}\n`;
}

/**
 * Persist values to .env (mode 0600) and apply them to process.env so they work
 * without a restart. Never logs the values.
 */
function saveEnvValues(values) {
  const file = envFilePath();
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  for (const [key, value] of Object.entries(values)) {
    if (!/^[A-Z0-9_]+$/.test(key)) throw new Error(`Invalid env key ${key}`);
    text = setEnvLine(text, key, value);
  }
  fs.writeFileSync(file, text, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  for (const [key, value] of Object.entries(values)) process.env[key] = String(value);
  return file;
}

module.exports = { saveEnvValues, setEnvLine, formatEnvValue, envFilePath };
