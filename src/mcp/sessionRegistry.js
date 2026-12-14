import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';

// MCP Apps may use a separate transport session from model-invoked tools.
// Sessions are process-local; permission profiles are shared per authenticated
// tenant and persisted so a runtime restart does not reset user choices.
const sessions = new Map();
const tenantProfiles = new Map();
let profilesLoaded = false;

const SANDBOX_MODES = new Set(['read_only', 'workspace_write', 'full_access']);
const MODES = new Set(['plan', 'build']);

function normalizeProfile(value, defaults = {}) {
  const profile = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const mode = MODES.has(profile.mode) ? profile.mode : 'build';
  let sandbox = SANDBOX_MODES.has(profile.sandbox)
    ? profile.sandbox
    : (SANDBOX_MODES.has(defaults.sandbox) ? defaults.sandbox : 'workspace_write');
  let network = typeof profile.network === 'boolean' ? profile.network : !!defaults.network;
  let alwaysAllow = typeof profile.alwaysAllow === 'boolean' ? profile.alwaysAllow : false;

  // Keep the user's saved preference intact. Execution still enforces the
  // server's hard limits in resolveSandbox(), even if policy later tightens.
  if (mode === 'plan') {
    sandbox = 'read_only';
    network = false;
    alwaysAllow = false;
  }
  return { mode, sandbox, network, alwaysAllow };
}

function loadProfiles() {
  if (profilesLoaded) return;
  profilesLoaded = true;
  try {
    const parsed = JSON.parse(fs.readFileSync(config.permissionProfilesPath, 'utf8'));
    const records = parsed?.version === 1 && parsed.profiles && typeof parsed.profiles === 'object'
      ? parsed.profiles
      : null;
    if (!records || Array.isArray(records)) throw new Error('Unsupported permission profile file format');
    for (const [tenant, profile] of Object.entries(records)) {
      if (tenant) tenantProfiles.set(tenant, normalizeProfile(profile));
    }
  } catch (error) {
    if (error.code === 'ENOENT') return;
    profilesLoaded = false;
    throw new Error(`Cannot load tenant permission profiles (${config.permissionProfilesPath}): ${error.message}`);
  }
}

function persistProfiles() {
  const file = config.permissionProfilesPath;
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const payload = JSON.stringify({ version: 1, updated_at: new Date().toISOString(), profiles: Object.fromEntries(tenantProfiles) }, null, 2) + '\n';
  const temp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temp, payload, { mode: 0o600 });
    fs.renameSync(temp, file);
    fs.chmodSync(file, 0o600);
  } catch (error) {
    try { fs.unlinkSync(temp); } catch { /* best effort cleanup */ }
    throw new Error(`Cannot persist tenant permission profiles (${file}): ${error.message}`);
  }
}

export function registerMcpSession(ctx, defaults = {}) {
  if (!ctx?.mcpSession) throw new Error('mcpSession is required');
  if (!ctx?.tenant || typeof ctx.tenant !== 'string') throw new Error('authenticated tenant is required');
  loadProfiles();
  sessions.set(ctx.mcpSession, ctx);
  if (!tenantProfiles.has(ctx.tenant)) {
    tenantProfiles.set(ctx.tenant, normalizeProfile({}, defaults));
  }
}

export function getMcpSession(mcpSession, tenant) {
  const ctx = sessions.get(mcpSession);
  return ctx?.tenant === tenant ? ctx : null;
}

export function getTenantPermissionProfile(tenant) {
  loadProfiles();
  return tenantProfiles.get(tenant) ?? null;
}

export function setTenantPermissionProfile(tenant, profile) {
  loadProfiles();
  if (!tenant || typeof tenant !== 'string') throw new Error('authenticated tenant is required');
  const previous = tenantProfiles.get(tenant) ?? normalizeProfile();
  const next = normalizeProfile({ ...previous, ...profile });
  tenantProfiles.set(tenant, next);
  try {
    persistProfiles();
  } catch (error) {
    tenantProfiles.set(tenant, previous);
    throw error;
  }
  return { ...next };
}

export function unregisterMcpSession(mcpSession) {
  sessions.delete(mcpSession);
}
