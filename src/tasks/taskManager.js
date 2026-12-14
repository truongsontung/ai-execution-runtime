import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { logInfo, logError, redact } from '../logger.js';
import { resolveSandbox } from '../tools/sandbox.js';

const MAX_SNAPSHOT_OUTPUT_BYTES = 64 * 1024;

function sleep(ms) {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, Math.max(0, ms));
    t.unref?.();
  });
}

function tail(buffer, maxBytes) {
  const slice =
    buffer.length > maxBytes ? buffer.subarray(buffer.length - maxBytes) : buffer;
  return slice.toString('utf8');
}

function liveDuration(task) {
  if (task.started_ts && task.status === 'running') return Date.now() - task.started_ts;
  return task.duration_ms ?? 0;
}

/**
 * Central task registry shared by the MCP tools and the dashboard UI.
 *
 * - task_id doubles as the Codex connection-scoped processId, so Codex's own
 *   process manager (command/exec + outputDelta + terminate) does all the
 *   actual subprocess work; this class only tracks state and buffers.
 * - Monitoring runs independently of ChatGPT: the pending command/exec
 *   promise keeps updating status/output/exit_code in the background.
 */
export class TaskManager extends EventEmitter {
  constructor(client) {
    super();
    this.setMaxListeners(500);
    this.client = client;
    this.tasks = new Map();
    this.fileLocks = new Map();
    this._dirty = false;
    this._loadSnapshot();

    client.on('outputDelta', (delta) => this._onOutputDelta(delta));
    client.on('disconnected', () => this._onEngineDown());

    this._snapshotTimer = setInterval(() => {
      if (this._dirty) this._saveSnapshot();
    }, config.snapshotEveryMs);
    this._snapshotTimer.unref?.();
  }

  // ------------------------------------------------------------ lifecycle

  createTask(spec) {
    const task_id = 'task_' + crypto.randomUUID();
    const task = {
      task_id,
      argv: spec.argv,
      command: spec.command,
      cwd: spec.cwd,
      tenant: spec.tenant ?? config.defaultTenant,
      mcpSession: spec.mcpSession ?? null,
      owner_session_id: spec.owner_session_id ?? spec.mcpSession ?? null,
      // A connection ID is not an authenticated human identity. Keep this
      // null until an authentication provider supplies a verified principal.
      created_by: spec.created_by ?? null,
      last_modified_by: spec.mcpSession ?? null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      version: 1,
      read_cursors: new Map(),
      output_cursors: new Map(),
      tty: !!spec.tty,
      stdinEnabled: !!spec.stdinEnabled,
      sandbox: spec.sandbox,
      sandboxPolicy: spec.sandboxPolicy,
      sandboxEffective: spec.sandboxEffective ?? spec.sandbox,
      network: !!spec.network,
      approvalGranted: !!spec.approvalGranted,
      approval: null,
      env: spec.env ?? null,
      size: spec.size ?? { cols: 120, rows: 30 },
      timeoutMs: spec.timeoutMs ?? config.defaultTimeoutMs,
      outputLimitBytes: spec.outputLimitBytes ?? config.outputLimitBytes,
      status: 'queued',
      exit_code: null,
      error: null,
      timed_out: false,
      cancel_reason: null,
      started_at: null,
      started_ts: null,
      ended_at: null,
      duration_ms: 0,
      stdout: Buffer.alloc(0),
      stderr: Buffer.alloc(0),
      read_offset_stdout: 0,
      read_offset_stderr: 0,
      truncated: false,
      output_limit: {
        cap_bytes: spec.outputLimitBytes ?? config.outputLimitBytes,
        stdout_bytes: 0,
        stderr_bytes: 0,
      },
      createdAt: Date.now(),
    };
    this.tasks.set(task_id, task);
    this._dirty = true;
    this.emit('task_updated', this.publicView(task));
    return task;
  }

  createAwaitingApprovalTask(spec) {
    const task = this.createTask({
      ...spec,
      argv: spec.argv ?? ['<not-executed>'],
    });
    task.status = 'awaiting_approval';
    task.updated_at = new Date().toISOString();
    task.version = (task.version ?? 0) + 1;
    task.approval = {
      ...(spec.approval ?? {}),
      requested_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
      decision: 'pending',
    };
    task.started_at = new Date().toISOString();
    task.started_ts = Date.now();
    task.ended_at = task.started_at;
    task.duration_ms = 0;
    this.emit('task_updated', this.publicView(task));
    this._appendHistory(task);
    return task;
  }

  async decideApproval(task, { decision, actorSession, expectedVersion, confirmHighRisk = false, yieldMs = 1000 } = {}) {
    if (!task || task.status !== 'awaiting_approval') {
      return { ok: false, code: 'not_pending', message: 'This request is no longer awaiting approval.' };
    }
    if (expectedVersion !== undefined && expectedVersion !== task.version) {
      return { ok: false, code: 'version_conflict', message: 'The request changed. Refresh it before deciding.' };
    }
    if (task.owner_session_id && actorSession && actorSession !== task.owner_session_id) {
      return { ok: false, code: 'owner_control_required', message: 'Only the authenticated task owner may approve or deny this request.' };
    }
    if (task.approval?.decision !== 'pending') {
      return { ok: false, code: 'already_decided', message: 'This request already has a decision.' };
    }
    if (task.approval?.expires_at && Date.parse(task.approval.expires_at) <= Date.now()) {
      task.approval = { ...task.approval, decision: 'expired' };
      task.status = 'cancelled';
      task.cancel_reason = 'approval_expired';
      task.ended_at = new Date().toISOString();
      task.updated_at = task.ended_at;
      task.version++;
      this.emit('task_updated', this.publicView(task));
      this._appendHistory(task);
      this._dirty = true;
      return { ok: false, code: 'approval_expired', message: 'Approval window expired; submit the command again.' };
    }

    if (decision === 'deny') {
      task.approval = { ...task.approval, decision: 'denied', decided_at: new Date().toISOString(), decided_by: actorSession ?? null };
      task.status = 'cancelled';
      task.cancel_reason = 'approval_denied';
      task.ended_at = new Date().toISOString();
      task.updated_at = task.ended_at;
      task.last_modified_by = actorSession ?? task.last_modified_by;
      task.version++;
      this.emit('task_updated', this.publicView(task));
      this._appendHistory(task);
      this._dirty = true;
      return { ok: true, decision: 'denied', task: this.publicView(task) };
    }

    if (decision !== 'approve') return { ok: false, code: 'invalid_decision', message: 'Decision must be approve or deny.' };
    const scope = task.approval?.scope;
    if (scope === 'full_access' && confirmHighRisk !== true) {
      return { ok: false, code: 'high_risk_confirmation_required', message: 'Full Access requires an explicit high-risk confirmation.' };
    }
    const sb = resolveSandbox({ requested: scope, approval: 'granted', cwd: task.cwd, network: task.network });
    if (!sb.ok) {
      return { ok: false, code: 'server_policy_blocked', message: sb.approval?.reason ?? 'Server policy does not allow this escalation.' };
    }

    // apply_patch requests release their initial lease while waiting for a
    // human decision. Reacquire the exact target paths before resuming it.
    if (task.argv?.[1] === '--codex-run-as-apply-patch' && task.approval?.targets?.length) {
      const lock = this.acquireFileLocks(
        task.approval.targets.map((name) => path.resolve(task.cwd, name)),
        task.owner_session_id ?? actorSession ?? 'approval',
        45000
      );
      if (!lock.ok) {
        return { ok: false, code: 'file_locked', message: `A target file is being edited by another session: ${lock.path}`, owner_session_id: lock.owner_session_id };
      }
      task._approvalFileLock = lock;
    }

    task.sandboxPolicy = sb.policy;
    task.sandboxEffective = sb.name;
    task.approvalGranted = true;
    task.timeoutMs = task.timeoutMs > 0 ? task.timeoutMs : config.defaultTimeoutMs;
    task.ended_at = null;
    task.approval = { ...task.approval, decision: 'approved', decided_at: new Date().toISOString(), decided_by: actorSession ?? null, approved_scope: scope };
    task.last_modified_by = actorSession ?? task.last_modified_by;
    task.updated_at = new Date().toISOString();
    task.version++;
    this._dirty = true;
    this.emit('task_updated', this.publicView(task));
    try {
      const execution = await this.startTask(task, { yieldMs });
      return { ok: true, decision: 'approved', task: this.publicView(task), execution };
    } catch (err) {
      this.releaseFileLocks(task._approvalFileLock);
      task._approvalFileLock = null;
      task.status = 'failed';
      task.error = `approved command could not start: ${String(err?.message ?? err)}`;
      task.ended_at = new Date().toISOString();
      task.updated_at = task.ended_at;
      task.version++;
      this.emit('task_updated', this.publicView(task));
      this._appendHistory(task);
      this._dirty = true;
      return { ok: false, code: 'execution_start_failed', message: task.error, task: this.publicView(task) };
    }
  }

  /**
   * Start a sandboxed streaming exec (command/exec) in the background and
   * return once the process exits OR the yield window elapses — never holding
   * the MCP request open beyond yieldMs (tunnel request deadline is 120s).
   */
  async startTask(task, { yieldMs = config.yieldMs } = {}) {
    await this.client.ensureReady();

    task.status = 'running';
    task.updated_at = new Date().toISOString();
    task.version = (task.version ?? 0) + 1;
    task.started_at = new Date().toISOString();
    task.started_ts = Date.now();
    this.emit('task_updated', this.publicView(task));

    const params = {
      command: task.argv,
      processId: task.task_id,
      streamStdoutStderr: true,
      sandboxPolicy: task.sandboxPolicy,
      cwd: task.cwd,
      outputBytesCap: task.outputLimitBytes,
    };
    if (task.tty) {
      params.tty = true;
      params.streamStdin = true;
      params.size = task.size;
    } else if (task.stdinEnabled) {
      params.streamStdin = true;
    }
    if (task.timeoutMs > 0) params.timeoutMs = task.timeoutMs;
    else params.disableTimeout = true;
    if (task.env) params.env = task.env;

    const execPromise = this.client.request('command/exec', params, {
      timeoutMs: null,
    });
    task._exec = execPromise;
    task._approval = new Promise((resolve) => {
      task._approvalResolve = resolve;
    });

    execPromise
      .then((resp) => this._finalize(task, resp))
      .catch((err) => this._finalizeError(task, err));

    const yieldTimer = sleep(yieldMs).then(() => ({ kind: 'yield' }));
    const approvalRace = task._approval.then((approval) => ({
      kind: 'approval',
      approval,
    }));
    const execRace = execPromise
      .then((resp) => ({ kind: 'exit', resp }))
      .catch((error) => ({ kind: 'error', error }));

    return Promise.race([execRace, approvalRace, yieldTimer]);
  }

  /** Bounded (buffered) exec used for apply_patch — response carries output. */
  async runBuffered(task, { timeoutMs = 30000 } = {}) {
    await this.client.ensureReady();

    task.status = 'running';
    task.updated_at = new Date().toISOString();
    task.version = (task.version ?? 0) + 1;
    task.started_at = new Date().toISOString();
    task.started_ts = Date.now();
    this.emit('task_updated', this.publicView(task));

    const params = {
      command: task.argv,
      cwd: task.cwd,
      sandboxPolicy: task.sandboxPolicy,
      timeoutMs,
      outputBytesCap: task.outputLimitBytes,
    };

    const execPromise = this.client.request('command/exec', params, {
      timeoutMs: null,
    });
    task._exec = execPromise;
    execPromise
      .then((resp) => this._finalize(task, resp))
      .catch((err) => this._finalizeError(task, err));

    return execPromise;
  }

  // -------------------------------------------------------------- reading

  /**
   * Return output appended since the given byte offsets (incremental read).
   * Waits up to waitMs for new data while the task is running.
   */
  async readNew(task, { stdoutOffset, stderrOffset, waitMs = 0 } = {}) {
    // Reads are non-destructive. Each MCP client supplies its own offsets;
    // one reader must never advance another reader's cursor.
    let targetOut = stdoutOffset ?? 0;
    let targetErr = stderrOffset ?? 0;
    if (!Number.isFinite(targetOut) || targetOut < 0) targetOut = task.stdout.length;
    if (!Number.isFinite(targetErr) || targetErr < 0) targetErr = task.stderr.length;

    const deadline = Date.now() + Math.min(Math.max(waitMs, 0), config.maxWaitMs);
    while (
      Date.now() < deadline &&
      task.status === 'running' &&
      task.stdout.length <= targetOut &&
      task.stderr.length <= targetErr
    ) {
      await sleep(Math.min(150, Math.max(1, deadline - Date.now())));
    }

    const so = Math.min(targetOut, task.stdout.length);
    const se = Math.min(targetErr, task.stderr.length);
    return {
      stdout: task.stdout.subarray(so).toString('utf8'),
      stderr: task.stderr.subarray(se).toString('utf8'),
      stdout_offset: task.stdout.length,
      stderr_offset: task.stderr.length,
      had_new_output: task.stdout.length > so || task.stderr.length > se,
    };
  }

  // ------------------------------------------------------------- control

  async cancel(task, { reason = 'cancelled_by_user', actorSession = null } = {}) {
    if (task.status !== 'running' && task.status !== 'queued') {
      return { already_ended: true };
    }
    if (actorSession && actorSession !== task.owner_session_id) {
      return { forbidden: true };
    }
    // Set status first so _finalize keeps it (exit code still fills in).
    task.status = 'cancelled';
    task.last_modified_by = actorSession ?? task.last_modified_by;
    task.updated_at = new Date().toISOString();
    task.version = (task.version ?? 0) + 1;
    task.cancel_reason = reason;
    try {
      await this.client.request('command/exec/terminate', {
        processId: task.task_id,
      });
    } catch (err) {
      logError('terminate failed:', err.message);
      task.error = `terminate failed: ${err.message}`;
    }
    const deadline = Date.now() + 3000;
    while (!task.ended_at && Date.now() < deadline) await sleep(50);
    task.duration_ms = liveDuration(task);
    this.emit('task_updated', this.publicView(task));
    this._appendHistory(task);
    this._dirty = true;
    return { cancelled: true };
  }

  acquireFileLocks(paths, ownerSessionId, leaseMs = 60000) {
    const now = Date.now();
    const keys = [...new Set(paths)].sort();
    for (const key of keys) {
      const current = this.fileLocks.get(key);
      if (current && current.expiresAt <= now) this.fileLocks.delete(key);
      const active = this.fileLocks.get(key);
      if (active && active.ownerSessionId !== ownerSessionId) {
        return { ok: false, path: key, owner_session_id: active.ownerSessionId, expires_at: new Date(active.expiresAt).toISOString() };
      }
    }
    const token = crypto.randomUUID();
    const expiresAt = now + leaseMs;
    for (const key of keys) this.fileLocks.set(key, { ownerSessionId, token, expiresAt });
    return { ok: true, token, paths: keys };
  }

  releaseFileLocks(lock) {
    if (!lock?.ok) return;
    for (const key of lock.paths) {
      const current = this.fileLocks.get(key);
      if (current?.token === lock.token) this.fileLocks.delete(key);
    }
  }

  // ------------------------------------------------------------ queries

  list({ tenant, status, limit, ownerSessionId, sessionFilter } = {}) {
    let items = [...this.tasks.values()];
    if (tenant) items = items.filter((t) => t.tenant === tenant);
    if (status) items = items.filter((t) => t.status === status);
    if (sessionFilter === 'mine' && ownerSessionId) items = items.filter((t) => t.owner_session_id === ownerSessionId);
    if (sessionFilter && sessionFilter !== 'mine' && sessionFilter !== 'all') items = items.filter((t) => t.owner_session_id === sessionFilter);
    items.sort((a, b) => b.createdAt - a.createdAt);
    if (limit && limit > 0) items = items.slice(0, limit);
    return items.map((t) => this.publicView(t, { brief: true }));
  }

  get(taskId, tenant) {
    const task = this.tasks.get(taskId);
    if (!task) return null;
    // All sessions in one tenant can inspect shared tasks. Tenant isolation
    // remains mandatory and is enforced before returning the task.
    if (tenant && task.tenant !== tenant) return null;
    return task;
  }

  runningCount(tenant) {
    let n = 0;
    for (const t of this.tasks.values()) {
      if (tenant && t.tenant !== tenant) continue;
      if (t.status === 'running' || t.status === 'queued') n++;
    }
    return n;
  }

  publicView(task, { brief = false } = {}) {
    const view = {
      task_id: task.task_id,
      session_id: task.task_id,
      status: task.status,
      command: redact(task.command ?? ''),
      cwd: task.cwd,
      sandbox: task.sandbox,
      sandbox_effective: task.sandboxEffective,
      network: task.network ?? false,
      tty: task.tty,
      tenant: task.tenant,
      owner_session_id: task.owner_session_id ?? task.mcpSession ?? null,
      created_by: task.created_by ?? null,
      last_modified_by: task.last_modified_by ?? null,
      created_at: task.created_at ?? (task.createdAt ? new Date(task.createdAt).toISOString() : null),
      updated_at: task.updated_at ?? task.created_at ?? null,
      version: task.version ?? 1,
      exit_code: task.exit_code,
      error: task.error ? redact(task.error) : null,
      timed_out: task.timed_out,
      cancel_reason: task.cancel_reason,
      started_at: task.started_at,
      ended_at: task.ended_at,
      duration_ms: liveDuration(task),
      stdout_bytes: task.stdout.length,
      stderr_bytes: task.stderr.length,
      truncated: task.truncated,
      output_limit: task.output_limit,
      stdin_enabled: task.stdinEnabled,
      approval: task.approval,
      created_at: new Date(task.createdAt).toISOString(),
    };
    if (!brief) {
      view.stdout_preview = tail(task.stdout, 2048);
      view.stderr_preview = tail(task.stderr, 2048);
      view.stdout_offset = task.stdout.length;
      view.stderr_offset = task.stderr.length;
    }
    return view;
  }

  // ----------------------------------------------------------- internals

  _onOutputDelta({ processId, stream, buffer, capReached }) {
    const task = this.tasks.get(processId);
    if (!task || buffer.length === 0) {
      if (task && capReached) task.truncated = true;
      return;
    }
    const key = stream === 'stderr' ? 'stderr' : 'stdout';
    task[key] = Buffer.concat([task[key], buffer]);
    task.updated_at = new Date().toISOString();
    if (capReached) task.truncated = true;
    task.output_limit[`${key}_bytes`] = task[key].length;
    this._dirty = true;
    this.emit('task_output', {
      task_id: task.task_id,
      tenant: task.tenant,
      stream: key,
      text: buffer.toString('utf8'),
      cap_reached: !!capReached,
    });
  }

  _finalize(task, resp) {
    if (resp && typeof resp === 'object') {
      // Defensive: streamed output should have arrived via outputDelta, but
      // fall back to buffered fields if streaming was unavailable.
      if (resp.stdout && task.stdout.length === 0) {
        task.stdout = Buffer.from(resp.stdout);
      }
      if (resp.stderr && task.stderr.length === 0) {
        task.stderr = Buffer.from(resp.stderr);
      }
      task.exit_code = typeof resp.exitCode === 'number' ? resp.exitCode : null;
    }
    task.ended_at = new Date().toISOString();
    task.updated_at = task.ended_at;
    task.version = (task.version ?? 0) + 1;
    task.duration_ms = liveDuration(task);
    if (task.status === 'running' || task.status === 'queued') {
      task.status = task.exit_code === 0 ? 'completed' : 'failed';
      if (task.timeoutMs > 0 && task.duration_ms >= task.timeoutMs * 0.98) {
        task.timed_out = true;
      }
    }
    // 'cancelled' and 'awaiting_approval' set elsewhere are preserved.
    task.output_limit = {
      cap_bytes: task.outputLimitBytes,
      stdout_bytes: task.stdout.length,
      stderr_bytes: task.stderr.length,
    };
    this.releaseFileLocks(task._approvalFileLock);
    task._approvalFileLock = null;
    this.emit('task_updated', this.publicView(task));
    this._appendHistory(task);
    this._dirty = true;
  }

  _finalizeError(task, err) {
    task.error = String(err?.message ?? err);
    task.ended_at = new Date().toISOString();
    task.updated_at = task.ended_at;
    task.version = (task.version ?? 0) + 1;
    task.duration_ms = liveDuration(task);
    if (task.status === 'running' || task.status === 'queued') {
      task.status = 'failed';
    }
    this.releaseFileLocks(task._approvalFileLock);
    task._approvalFileLock = null;
    this.emit('task_updated', this.publicView(task));
    this._appendHistory(task);
    this._dirty = true;
  }

  _onEngineDown() {
    for (const task of this.tasks.values()) {
      if (task.status === 'running' || task.status === 'queued') {
        task.status = 'failed';
        task.error = 'codex app-server disconnected; process terminated';
        task.ended_at = new Date().toISOString();
        task.updated_at = task.ended_at;
        task.version = (task.version ?? 0) + 1;
        task.duration_ms = liveDuration(task);
        this.releaseFileLocks(task._approvalFileLock);
        task._approvalFileLock = null;
        this.emit('task_updated', this.publicView(task));
        this._appendHistory(task);
      }
    }
    this._dirty = true;
    this._saveSnapshot();
  }

  _appendHistory(task) {
    if (task.status === 'running' || task.status === 'queued') return;
    const ended = [...this.tasks.values()]
      .filter((t) => t.status !== 'running' && t.status !== 'queued')
      .sort((a, b) => a.createdAt - b.createdAt);
    const excess = ended.length - config.taskHistoryLimit;
    if (excess > 0) {
      for (const old of ended.slice(0, excess)) {
        this.tasks.delete(old.task_id);
      }
    }
  }

  _saveSnapshot() {
    try {
      const data = [...this.tasks.values()].map((t) => ({
        task_id: t.task_id,
        tenant: t.tenant,
        mcp_session: t.mcpSession,
        owner_session_id: t.owner_session_id ?? t.mcpSession ?? null,
        created_by: t.created_by ?? null,
        last_modified_by: t.last_modified_by ?? null,
        created_at: t.created_at ?? new Date(t.createdAt).toISOString(),
        updated_at: t.updated_at ?? t.created_at ?? null,
        version: t.version ?? 1,
        command: t.command,
        cwd: t.cwd,
        sandbox: t.sandbox,
        sandbox_effective: t.sandboxEffective,
        tty: t.tty,
        status: t.status,
        exit_code: t.exit_code,
        error: t.error,
        timed_out: t.timed_out,
        cancel_reason: t.cancel_reason,
        started_at: t.started_at,
        ended_at: t.ended_at,
        duration_ms: t.duration_ms,
        approval: t.approval,
        truncated: t.truncated,
        output_limit: t.output_limit,
        stdout_bytes: t.stdout.length,
        stderr_bytes: t.stderr.length,
        stdout: tail(t.stdout, MAX_SNAPSHOT_OUTPUT_BYTES),
        stderr: tail(t.stderr, MAX_SNAPSHOT_OUTPUT_BYTES),
      }));
      const tmp = `${config.snapshotPath}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(data));
      fs.renameSync(tmp, config.snapshotPath);
      this._dirty = false;
    } catch (err) {
      logError('task snapshot save failed:', err.message);
    }
  }

  _loadSnapshot() {
    try {
      if (!fs.existsSync(config.snapshotPath)) return;
      const data = JSON.parse(fs.readFileSync(config.snapshotPath, 'utf8'));
      for (const rec of data) {
        if (!rec || !rec.task_id) continue;
        const wasRunning = rec.status === 'running' || rec.status === 'queued';
        const wasAwaitingApproval = rec.status === 'awaiting_approval';
        const task = {
          task_id: rec.task_id,
          argv: ['<restored>'],
          command: rec.command ?? '',
          cwd: rec.cwd ?? config.workspaceRoot,
          tenant: rec.tenant ?? config.defaultTenant,
          mcpSession: rec.mcp_session ?? null,
          owner_session_id: rec.owner_session_id ?? rec.mcp_session ?? null,
          created_by: rec.created_by ?? null,
          last_modified_by: rec.last_modified_by ?? rec.mcp_session ?? null,
          created_at: rec.created_at ?? null,
          updated_at: rec.updated_at ?? rec.created_at ?? null,
          version: rec.version ?? 1,
          read_cursors: new Map(),
          output_cursors: new Map(),
          tty: !!rec.tty,
          stdinEnabled: false,
          sandbox: rec.sandbox ?? config.sandboxDefault,
          sandboxPolicy: null,
          sandboxEffective: rec.sandbox_effective ?? rec.sandbox ?? null,
          approvalGranted: false,
          approval: wasAwaitingApproval
            ? { ...(rec.approval ?? {}), decision: 'interrupted', reason: 'Approval request was not resumed after server restart. Submit the command again.' }
            : rec.approval ?? null,
          env: null,
          size: { cols: 120, rows: 30 },
          timeoutMs: 0,
          outputLimitBytes: rec.output_limit?.cap_bytes ?? config.outputLimitBytes,
          status: wasRunning ? 'failed' : wasAwaitingApproval ? 'cancelled' : rec.status,
          exit_code: wasRunning ? null : (rec.exit_code ?? null),
          error: wasRunning ? 'engine_restarted while task was running' : rec.error ?? null,
          timed_out: !!rec.timed_out,
          cancel_reason: wasAwaitingApproval ? 'approval_request_interrupted_by_restart' : rec.cancel_reason ?? null,
          started_at: rec.started_at ?? null,
          started_ts: null,
          ended_at: wasAwaitingApproval ? new Date().toISOString() : rec.ended_at ?? null,
          duration_ms: rec.duration_ms ?? 0,
          stdout: Buffer.from(rec.stdout ?? '', 'utf8'),
          stderr: Buffer.from(rec.stderr ?? '', 'utf8'),
          read_offset_stdout: 0,
          read_offset_stderr: 0,
          truncated: !!rec.truncated,
          output_limit: rec.output_limit ?? null,
          createdAt: rec.created_at ? Date.parse(rec.created_at) || Date.now() : Date.now(),
          _restored: true,
        };
        this.tasks.set(task.task_id, task);
      }
      if (this.tasks.size > 0) {
        logInfo(`restored ${this.tasks.size} task(s) from snapshot`);
      }
    } catch (err) {
      logError('task snapshot load failed:', err.message);
    }
  }
}
