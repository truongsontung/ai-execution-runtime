import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnvFile } from 'node:process';

// Load this installation's .env before configuration modules read process.env.
// Existing process/service variables always take precedence over the file.
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
try {
  loadEnvFile(path.join(projectRoot, '.env'));
} catch (error) {
  if (error?.code !== 'ENOENT') throw error;
}
