import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { redact } from '../logger.js';
import { resolveSandbox, resolveCwd } from './sandbox.js';
import { getTenantPermissionProfile } from '../mcp/sessionRegistry.js';

const PATCH_TIMEOUT_MS = 30000;

/**
 * apply_patch — apply a Codex unified patch via `codex --codex-run-as-apply-patch`
 * executed inside the sandboxed exec runtime. Success is reported ONLY when
 * Codex itself confirms the files were written (§9-C).
 */
export async function applyPatch(tm, args, ctx) {
  const profile = getTenantPermissionProfile(ctx.tenant) ?? { mode: 'build', sandbox: config.sandboxDefault, network: config.networkAccess, alwaysAllow: false };
  if (profile.mode === 'plan') {
    return {
      isError: true,
      result: {
        success: false,
        status: 'rejected',
        stdout: '', stderr: '', files_changed: [], task_id: null, session_id: null,
        error: { code: 'plan_mode_read_only', message: 'Plan Mode is read-only for this tenant. Switch to Build Mode before applying patches.' },
      },
    };
  }
  const cwd = resolveCwd(args.cwd);
  const patch = typeof args.patch === 'string' ? args.patch : '';
  const relativeTargets = [...patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm), ...patch.matchAll(/^\*\*\* Move to: (.+)$/gm)]
    .map((match) => match[1].trim());
  const lock = relativeTargets.length
    ? tm.acquireFileLocks(relativeTargets.map((name) => path.resolve(cwd, name)), ctx.controlIdentity ?? ctx.mcpSession, 45000)
    : { ok: true, paths: [] };
  if (!lock.ok) {
    return {
      isError: true,
      result: {
        success: false,
        status: 'failed',
        stdout: '',
        stderr: '',
        files_changed: [],
        task_id: null,
        session_id: null,
        cwd,
        error: {
          code: 'file_locked',
          message: `File is currently being edited by another MCP session: ${lock.path}`,
          owner_session_id: lock.owner_session_id,
          expires_at: lock.expires_at,
        },
      },
    };
  }
  try {
    return await applyPatchUnlocked(tm, args, ctx, profile);
  } finally {
    tm.releaseFileLocks(lock);
  }
}

async function applyPatchUnlocked(tm, args, ctx, profile) {
  const started = Date.now();
  const cwd = resolveCwd(args.cwd);
  const patch = args.patch;

  const base = (status, extra = {}) => ({
    success: status === 'applied',
    status,
    stdout: extra.stdout ?? '',
    stderr: extra.stderr ?? '',
    files_changed: extra.files_changed ?? [],
    error: extra.error ?? null,
    duration_ms: Date.now() - started,
    task_id: extra.task_id ?? null,
    session_id: extra.task_id ?? null,
    owner_session_id: ctx.controlIdentity ?? ctx.mcpSession ?? null,
    created_by: ctx.createdBy ?? null,
    last_modified_by: ctx.mcpSession ?? null,
    cwd,
    sandbox: extra.sandbox ?? null,
    ...(extra.approval ? { approval: extra.approval } : {}),
  });

  if (typeof patch !== 'string' || !patch.includes('*** Begin Patch')) {
    return {
      isError: true,
      result: base('rejected', {
        error:
          'Invalid patch text: patch must contain "*** Begin Patch" ... "*** End Patch" markers',
      }),
    };
  }

  if (!fs.existsSync(cwd)) {
    return {
      isError: true,
      result: base('failed', {
        error: `Working directory does not exist: ${cwd}`,
      }),
    };
  }

  const rank = { read_only: 0, workspace_write: 1, full_access: 2 };
  const profileSandbox = profile.sandbox || config.sandboxDefault;
  const sandboxRequested = args.sandbox || profileSandbox;
  if (profileSandbox === 'read_only' || rank[sandboxRequested] > rank[profileSandbox]) {
    return {
      isError: true,
      result: base('rejected', {
        error: profileSandbox === 'read_only'
          ? 'This tenant is Read Only. Switch to Build Mode with write permissions before applying patches.'
          : `This tenant is limited to ${profileSandbox}. Update tenant permissions with permission_set before requesting ${sandboxRequested}.`,
      }),
    };
  }
  const withinProfile = rank[sandboxRequested] <= rank[profileSandbox];
  const sessionAutoApproval = profile.alwaysAllow && withinProfile;
  const sb = resolveSandbox({
    requested: sandboxRequested,
    approval: args.approval === 'granted' || sessionAutoApproval ? 'granted' : undefined,
    cwd,
  });

  const spec = {
    command: `apply_patch (${patch.split('\n').length} lines)`,
    cwd,
    tty: false,
    stdinEnabled: false,
    sandbox: sandboxRequested,
    sandboxEffective: sb.ok ? sb.name : sandboxRequested,
    tenant: ctx.tenant,
    mcpSession: ctx.mcpSession,
    owner_session_id: ctx.controlIdentity ?? ctx.mcpSession,
    created_by: ctx.createdBy ?? null,
    outputLimitBytes: config.outputLimitBytes,
    timeoutMs: PATCH_TIMEOUT_MS,
  };

  if (!sb.ok) {
    const task = tm.createAwaitingApprovalTask({
      ...spec,
      argv: [config.codexBin, '--codex-run-as-apply-patch', patch],
      approval: {
        ...sb.approval,
        targets: [...patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm), ...patch.matchAll(/^\*\*\* Move to: (.+)$/gm)]
          .map((match) => match[1].trim()),
      },
      timeoutMs: 0,
    });
    return {
      isError: false,
      result: base('awaiting_approval', {
        task_id: task.task_id,
        sandbox: sandboxRequested,
        approval: sb.approval,
        error: sb.approval.reason,
      }),
    };
  }

  const task = tm.createTask({
    ...spec,
    argv: [config.codexBin, '--codex-run-as-apply-patch', patch],
    sandboxPolicy: sb.policy,
    approvalGranted: !!sb.escalated,
  });

  let resp;
  try {
    resp = await tm.runBuffered(task, { timeoutMs: PATCH_TIMEOUT_MS });
  } catch (err) {
    return {
      isError: true,
      result: base('failed', {
        task_id: task.task_id,
        sandbox: task.sandboxEffective,
        stdout: task.stdout.toString('utf8'),
        stderr: task.stderr.toString('utf8'),
        error: redact(String(err.message ?? err)),
      }),
    };
  }

  const stdout = resp?.stdout ?? '';
  const stderr = resp?.stderr ?? '';
  const exitCode = typeof resp?.exitCode === 'number' ? resp.exitCode : null;
  const applied = exitCode === 0 && /Success\./.test(stdout);
  const filesChanged = parseFilesChanged(stdout);

  let status;
  let error = null;
  if (applied) {
    status = 'applied';
  } else {
    const combined = `${stdout}\n${stderr}`;
    const parseLike =
      /invalid patch|parse error|expected|missing|unknown line|malformed|begin patch|end patch/i.test(
        combined
      );
    status = parseLike ? 'rejected' : 'failed';
    error =
      firstErrorLine(stderr) ||
      firstErrorLine(stdout) ||
      `apply_patch exited with code ${exitCode}`;
    error = redact(error);
  }

  return {
    isError: status !== 'applied',
    result: base(status, {
      task_id: task.task_id,
      stdout,
      stderr,
      files_changed: filesChanged,
      error,
      sandbox: task.sandboxEffective,
    }),
  };
}

/** Parse "… the following files:" blocks emitted by Codex's apply_patch. */
function parseFilesChanged(stdout) {
  const files = [];
  let collecting = false;
  for (const line of stdout.split('\n')) {
    if (/the following files:/i.test(line)) {
      collecting = true;
      continue;
    }
    if (collecting) {
      if (!line.trim()) {
        collecting = false;
        continue;
      }
      // Lines look like "M /path/file", "A file.txt", "D /path" or "  /path".
      const cleaned = line.trim().replace(/^[AMDR]\s+/, '');
      if (cleaned) files.push(cleaned);
    }
  }
  return [...new Set(files)];
}

function firstErrorLine(text) {
  if (!text) return null;
  const line = text
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l);
  return line || null;
}
