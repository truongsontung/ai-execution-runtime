import './env.js';
import os from 'node:os';
import path from 'node:path';

const home = os.homedir();
const env = process.env;

function bool(value, defaultValue) {
  if (value === undefined || value === '') return defaultValue;
  return /^(1|true|yes|on)$/i.test(value);
}

function int(value, defaultValue) {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isFinite(n) ? n : defaultValue;
}

const SANDBOX_MODES = ['read_only', 'workspace_write', 'full_access'];
const logDir = env.LOG_DIR || path.join(home, 'ai-execution-runtime', 'logs');

export const config = {
  // HTTP / MCP endpoint (loopback by default; tunnel-client reaches it locally)
  host: env.MCP_HOST || '127.0.0.1',
  port: int(env.MCP_PORT, 3001),
  mcpAuthToken: env.MCP_AUTH_TOKEN || '',
  // OAuth 2.0 issuer must be the stable public HTTPS origin (no trailing slash).
  oauthIssuerUrl: env.OAUTH_ISSUER_URL || '',
  oauthStorePath: env.OAUTH_STORE_PATH || path.join(logDir, 'oauth-store.json'),
  allowInsecureLocal: bool(env.ALLOW_INSECURE_LOCAL, false),

  // Codex execution engine
  codexBin: env.CODEX_BIN || path.join(home, '.local', 'bin', 'codex'),

  // Execution scope / sandbox policy
  workspaceRoot: path.resolve(env.WORKSPACE_ROOT || home),
  defaultWorkingDirectory: path.resolve(env.DEFAULT_WORKING_DIRECTORY || env.WORKSPACE_ROOT || home),
  extraWritableRoots: (env.EXTRA_WRITABLE_ROOTS || '')
    .split(':')
    .filter(Boolean)
    .map((p) => path.resolve(p)),
  sandboxDefault: SANDBOX_MODES.includes(env.SANDBOX_DEFAULT) ? env.SANDBOX_DEFAULT : 'workspace_write',
  networkAccess: bool(env.NETWORK_ACCESS, false),
  allowNetworkAccess: bool(env.ALLOW_NETWORK_ACCESS, false),
  allowFullAccess: bool(env.ALLOW_FULL_ACCESS, false),

  // Timeouts / output limits (tunnel request deadline is 120s)
  defaultTimeoutMs: int(env.DEFAULT_TIMEOUT_MS, 60000),
  yieldMs: int(env.YIELD_MS, 5000),
  maxWaitMs: int(env.MAX_WAIT_MS, 10000),
  outputLimitBytes: int(env.OUTPUT_LIMIT_BYTES, 1024 * 1024),

  // Task registry
  taskHistoryLimit: int(env.TASK_HISTORY_LIMIT, 300),
  snapshotEveryMs: int(env.SNAPSHOT_EVERY_MS, 5000),

  // Tenant isolation (bearer-token bindings; never a caller-selected header)
  tenantAllowlist: (env.TENANT_ALLOWLIST || 'default')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  // JSON map: {"bearer-token":"tenant-name"}. Never trust an arbitrary
  // MCP_TENANT_HEADER value as an authorization boundary.
  tenantTokens: (() => {
    try {
      const parsed = JSON.parse(env.MCP_TENANT_TOKENS || '{}');
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('MCP_TENANT_TOKENS must be a JSON object');
      }
      return parsed;
    } catch (error) {
      throw new Error(`Invalid MCP_TENANT_TOKENS: ${error.message}`);
    }
  })(),
  defaultTenant: 'default',

  // Dashboard
  uiToken: env.UI_TOKEN || '',
  uiTenant: env.UI_TENANT || 'default',
  // Embedded MCP App UI (ChatGPT widgets). Disabled by default so ChatGPT,
  // Gemini, and Claude share the same standard tool + code-block approval flow.
  enableMcpAppUi: bool(env.ENABLE_MCP_APP_UI, false),

  // OpenAI Secure MCP Tunnel
  tunnelId: env.TUNNEL_ID || '',

  // Logging
  logDir,
  opsLogPath: path.join(logDir, 'ops.jsonl'),
  snapshotPath: path.join(logDir, 'tasks-snapshot.json'),
  permissionProfilesPath: env.PERMISSION_PROFILES_PATH || path.join(logDir, 'permission-profiles.json'),
};

export const SANDBOX_ORDER = { read_only: 0, workspace_write: 1, full_access: 2 };

export const TASK_STATUSES = [
  'queued',
  'running',
  'completed',
  'failed',
  'cancelled',
  'awaiting_approval',
];
