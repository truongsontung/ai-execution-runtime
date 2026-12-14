import fs from 'node:fs';
import { config } from './config.js';

fs.mkdirSync(config.logDir, { recursive: true });

const opsStream = fs.createWriteStream(config.opsLogPath, { flags: 'a' });

// Secrets must never appear in task/operation logs (requirement §6).
const SECRET_PATTERNS = [
  [/sk-[A-Za-z0-9_-]{10,}/g, 'sk-***'],
  [/\b(tunnel)_[A-Za-z0-9]{8,}/gi, '$1_***'],
  [
    /\b(bearer|token|api[_-]?key|password|passwd|secret|authorization)\s*[:=]\s*\S+/gi,
    '$1=***',
  ],
];

export function redact(text) {
  if (typeof text !== 'string') return text;
  let out = text;
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

export function logOp(entry) {
  const record = { ts: new Date().toISOString(), ...entry };
  if (typeof record.command === 'string') record.command = redact(record.command);
  try {
    opsStream.write(JSON.stringify(record) + '\n');
  } catch {
    /* never fail the tool call because of logging */
  }
}

export function logInfo(...args) {
  console.log(new Date().toISOString(), '[info]', ...args);
}

export function logError(...args) {
  console.error(new Date().toISOString(), '[error]', ...args);
}
