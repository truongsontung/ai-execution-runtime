import fs from 'node:fs';
import { config } from '../config.js';
import { redact } from '../logger.js';
import { resolveSandbox, resolveCwd } from './sandbox.js';
import { getTenantPermissionProfile } from '../mcp/sessionRegistry.js';

/**
 * exec_command — run a shell command through Codex's sandboxed exec runtime.
 * Returns the Tool Result Protocol shape (§9-A): task_id/session_id, stdout,
 * stderr, exit_code, status, duration_ms, truncated, output_limit.
 */
export async function execCommand(tm, args, ctx) {
  const cwd = resolveCwd(args.cwd);

  if (!fs.existsSync(cwd)) {
    return {
      isError: true,
      result: {
        task_id: null,
        session_id: null,
        status: 'failed',
        stdout: '',
        stderr: '',
        exit_code: null,
        duration_ms: 0,
        truncated: false,
        output_limit: null,
        error: {
          code: 'cwd_not_found',
          message: `Working directory does not exist: ${cwd}`,
        },
      },
    };
  }

  const profile = getTenantPermissionProfile(ctx.tenant) ?? { mode: 'build', sandbox: config.sandboxDefault, network: config.networkAccess, alwaysAllow: false };
  if (profile.mode === 'plan') {
    // Plan Mode is a hard read-only ceiling for this tenant profile.
    args = { ...args, sandbox: 'read_only', network: false };
  }
  const rank = { read_only: 0, workspace_write: 1, full_access: 2 };
  const profileSandbox = profile.sandbox || config.sandboxDefault;
  const sandboxRequested = args.sandbox || profileSandbox;
  // Codex's dangerFullAccess policy is intentionally unrestricted and cannot
  // guarantee network isolation. Do not claim network=false while using it.
  if (sandboxRequested === 'full_access' && (args.network === false || !profile.network)) {
    return {
      isError: true,
      result: {
        task_id: null, session_id: null, status: 'rejected', stdout: '', stderr: '',
        exit_code: null, duration_ms: 0, truncated: false, output_limit: null,
        error: {
          code: 'network_isolation_unavailable_in_full_access',
          message: 'Full Access cannot guarantee network isolation. Select workspace_write or read_only for a command with network=false, or explicitly request network access if permitted.',
        },
      },
    };
  }
  if (rank[sandboxRequested] > rank[profileSandbox]) {
    return {
      isError: true,
      result: {
        task_id: null, session_id: null, status: 'rejected', stdout: '', stderr: '',
        exit_code: null, duration_ms: 0, truncated: false, output_limit: null,
        error: {
          code: 'session_permission_limit',
          message: `This tenant is limited to ${profileSandbox}. Update tenant permissions with permission_set before requesting ${sandboxRequested}.`,
        },
      },
    };
  }
  if (args.network === true && (!profile.network || (!config.networkAccess && !config.allowNetworkAccess))) {
    return {
      isError: true,
      result: {
        task_id: null, session_id: null, status: 'rejected', stdout: '', stderr: '',
        exit_code: null, duration_ms: 0, truncated: false, output_limit: null,
        error: {
          code: 'session_network_permission_denied',
          message: 'Network Access is disabled for this tenant. Enable it with permission_set first (after user confirmation).',
        },
      },
    };
  }
  // Network is opt-in per command. A saved tenant preference grants the
  // tenant eligibility; it must never silently turn on networking when the
  // caller explicitly omitted network or set it to false.
  const networkRequested = (args.network === true || sandboxRequested === 'full_access')
    && profile.mode === 'build' && !!profile.network;
  const withinProfile = rank[sandboxRequested] <= rank[profileSandbox]
    && (!networkRequested || (!!profile.network && (config.networkAccess || config.allowNetworkAccess)));
  const sessionAutoApproval = profile.mode === 'build' && profile.alwaysAllow && withinProfile;
  const sb = resolveSandbox({
    requested: sandboxRequested,
    approval: args.approval === 'granted' || sessionAutoApproval ? 'granted' : undefined,
    cwd,
    network: networkRequested,
  });

  const baseSpec = {
    command: args.command,
    cwd,
    tty: !!args.tty,
    stdinEnabled: !!args.stdin || !!args.tty,
    sandbox: sandboxRequested,
    sandboxEffective: sb.ok ? sb.name : sandboxRequested,
    network: networkRequested,
    tenant: ctx.tenant,
    mcpSession: ctx.mcpSession,
    owner_session_id: ctx.controlIdentity ?? ctx.mcpSession,
    created_by: ctx.createdBy ?? null,
    env: args.env,
    size: { cols: args.cols || 120, rows: args.rows || 30 },
    outputLimitBytes: args.output_limit_bytes || config.outputLimitBytes,
  };

  if (!sb.ok) {
    // Permission escalation needed: return an approval request, do NOT run.
    const task = tm.createAwaitingApprovalTask({
      ...baseSpec,
      argv: ['bash', '-lc', args.command],
      approval: sb.approval,
      timeoutMs: 0,
    });
    return {
      isError: false,
      result: buildResult(task, { approval: sb.approval }),
    };
  }

  const task = tm.createTask({
    ...baseSpec,
    argv: ['bash', '-lc', args.command],
    sandboxPolicy: sb.policy,
    approvalGranted: !!sb.escalated,
    timeoutMs:
      args.timeout_ms === undefined || args.timeout_ms === null
        ? config.defaultTimeoutMs
        : args.timeout_ms,
  });

  const first = await tm.startTask(task, {
    yieldMs: args.yield_ms ?? config.yieldMs,
  });

  // Advance read offsets: this result already delivered everything so far.
  task.read_offset_stdout = task.stdout.length;
  task.read_offset_stderr = task.stderr.length;
  task.read_cursors?.set(ctx.mcpSession, {
    stdout: task.stdout.length,
    stderr: task.stderr.length,
  });

  if (first.kind === 'approval') {
    return {
      isError: false,
      result: buildResult(task, { approval: first.approval }),
    };
  }

  const result = buildResult(task, {});
  const hard =
    result.error != null &&
    ['engine_error', 'cwd_not_found'].includes(result.error.code);
  return { isError: hard, result };
}

/** Shape a task into the §9-A/§9-B result contract. */
export function buildResult(task, { approval, newOutput } = {}) {
  const running = task.status === 'running' || task.status === 'queued';
  const result = {
    task_id: task.task_id,
    session_id: task.task_id,
    status: task.status,
    stdout: newOutput ? newOutput.stdout : task.stdout.toString('utf8'),
    stderr: newOutput ? newOutput.stderr : task.stderr.toString('utf8'),
    exit_code: running ? null : task.exit_code,
    duration_ms: running
      ? task.started_ts
        ? Date.now() - task.started_ts
        : 0
      : task.duration_ms ?? 0,
    truncated: task.truncated,
    output_limit: task.output_limit,
    cwd: task.cwd,
    sandbox: task.sandboxEffective ?? task.sandbox,
    network: task.network ?? false,
    owner_session_id: task.owner_session_id ?? task.mcpSession ?? null,
    created_by: task.created_by ?? null,
    last_modified_by: task.last_modified_by ?? null,
    created_at: task.created_at ?? null,
    updated_at: task.updated_at ?? null,
    version: task.version ?? 1,
  };
  if (task.timed_out) result.timed_out = true;
  if (task.error) result.error = { code: 'engine_error', message: redact(task.error) };
  if (approval ?? task.approval) result.approval = approval ?? task.approval;
  if (task.cancel_reason) result.cancel_reason = task.cancel_reason;
  return result;
}
