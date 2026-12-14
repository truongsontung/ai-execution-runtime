import path from 'node:path';
import { config, SANDBOX_ORDER } from '../config.js';

/**
 * Resolve the sandbox policy for a tool call.
 *
 * - Requests at or below the configured default are executed immediately.
 * - Sandbox and per-call network escalations require explicit approval plus
 *   the corresponding server-side allow flag. Otherwise a pending request is
 *   returned; the UI can never override the server's maximum policy.
 */
export function resolveSandbox({ requested, approval, cwd, network } = {}) {
  const req = SANDBOX_ORDER[requested] !== undefined ? requested : config.sandboxDefault;
  const def = config.sandboxDefault;
  // The per-call decision is authoritative: config.networkAccess controls
  // whether an explicit network request is already permitted, not whether
  // every command silently receives network access.
  const net = !!network;
  const sandboxEscalation = SANDBOX_ORDER[req] > SANDBOX_ORDER[def];
  const networkEscalation = !!network && !config.networkAccess;
  const flags = [];
  const reasons = [];

  if (sandboxEscalation) {
    if (req === 'full_access' && !config.allowFullAccess) {
      flags.push('ALLOW_FULL_ACCESS');
      reasons.push('Server flag ALLOW_FULL_ACCESS is disabled.');
    }
    if (approval !== 'granted') reasons.push('Explicit approval is required for this sandbox escalation.');
  }
  if (networkEscalation) {
    if (!config.allowNetworkAccess) {
      flags.push('ALLOW_NETWORK_ACCESS');
      reasons.push('Server flag ALLOW_NETWORK_ACCESS is disabled.');
    }
    if (approval !== 'granted') reasons.push('Explicit approval is required to enable network access for this request.');
  }

  if (reasons.length) {
    return {
      ok: false,
      approval: {
        scope: req,
        current_default: def,
        network_access: networkEscalation,
        reason: `Requested sandbox "${req}"${sandboxEscalation ? ` is stronger than the configured default "${def}"` : ''}. ${reasons.join(' ')}`,
        required_param: 'approval',
        granted_value: 'granted',
        config_flag: flags.length ? [...new Set(flags)].join(',') : null,
        command_preview: typeof cwd === 'string' ? `cwd=${cwd}` : null,
      },
    };
  }

  return {
    ok: true,
    name: req,
    policy: buildPolicy(req, cwd, net),
    escalated: sandboxEscalation || networkEscalation,
  };
}

function buildPolicy(name, cwd, network) {
  if (name === 'read_only') {
    return { type: 'readOnly', networkAccess: !!network };
  }
  if (name === 'full_access') {
    return { type: 'dangerFullAccess' };
  }
  const roots = [config.workspaceRoot, ...config.extraWritableRoots];
  return {
    type: 'workspaceWrite',
    writableRoots: roots,
    networkAccess: !!network,
    excludeTmpdirEnvVar: false,
    excludeSlashTmp: false,
  };
}

export function resolveCwd(cwd) {
  return path.resolve(cwd || config.defaultWorkingDirectory || config.workspaceRoot);
}
