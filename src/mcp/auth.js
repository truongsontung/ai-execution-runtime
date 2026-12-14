import { timingSafeEqual } from 'node:crypto';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);
const MIN_TOKEN_BYTES = 32;

function isStrongToken(token) {
  return typeof token === 'string' && Buffer.byteLength(token, 'utf8') >= MIN_TOKEN_BYTES &&
    !/^(change_me|replace_me|your[-_])/i.test(token);
}

function safeEqual(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function validateAuthConfiguration(config) {
  const hasSharedToken = Boolean(config.mcpAuthToken);
  const entries = Object.entries(config.tenantTokens || {});
  const invalidTenantToken = entries.find(([token, binding]) => {
    const tenant = typeof binding === 'string' ? binding : binding?.tenant;
    return !isStrongToken(token) || typeof tenant !== 'string' || !config.tenantAllowlist.includes(tenant);
  });

  if (hasSharedToken && !isStrongToken(config.mcpAuthToken)) {
    throw new Error(`MCP_AUTH_TOKEN must be a randomly generated secret of at least ${MIN_TOKEN_BYTES} bytes; see SECURITY.md.`);
  }
  if (invalidTenantToken) {
    throw new Error('Every MCP_TENANT_TOKENS key must be a strong token bound to a tenant in TENANT_ALLOWLIST.');
  }
  if (hasSharedToken || entries.length > 0) return true;

  if (config.allowInsecureLocal && LOOPBACK_HOSTS.has(config.host)) return true;
  throw new Error('MCP authentication is not configured. Set MCP_AUTH_TOKEN (recommended) or MCP_TENANT_TOKENS. ALLOW_INSECURE_LOCAL=true is permitted only for loopback development.');
}

function findTenantToken(token, config) {
  for (const [candidate, binding] of Object.entries(config.tenantTokens || {})) {
    if (safeEqual(token, candidate)) return binding;
  }
  return null;
}

export function isAuthorizedBearer(header, config) {
  const match = typeof header === 'string' ? /^Bearer\s+(.+)$/i.exec(header) : null;
  if (!match) return Boolean(config.allowInsecureLocal && LOOPBACK_HOSTS.has(config.host) && !config.mcpAuthToken && Object.keys(config.tenantTokens || {}).length === 0);
  const token = match[1].trim();
  if (config.mcpAuthToken && safeEqual(token, config.mcpAuthToken)) return true;
  return findTenantToken(token, config) !== null;
}

export function resolveBearerBinding(header, config) {
  const match = typeof header === 'string' ? /^Bearer\s+(.+)$/i.exec(header) : null;
  if (!match) return null;
  return findTenantToken(match[1].trim(), config);
}
