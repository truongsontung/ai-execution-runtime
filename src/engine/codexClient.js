import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { config } from '../config.js';
import { logInfo, logError } from '../logger.js';

/**
 * JSON-RPC 2.0 client for `codex app-server --stdio`.
 *
 * Reuses Codex CLI's own execution engine (sandboxing via bubblewrap, PTY,
 * process management, output caps, timeouts, apply_patch) WITHOUT touching any
 * agent/model/thread methods. Only these method families are ever sent:
 *   - initialize / initialized            (handshake)
 *   - command/exec (+ write/resize/terminate)
 *   - process/*                           (备用 process manager surface)
 * Server->client approval requests are intercepted and never auto-approved.
 */

const APPROVAL_METHODS = new Set([
  'execCommandApproval',
  'applyPatchApproval',
  'item/commandExecution/requestApproval',
  'item/fileChange/requestApproval',
  'item/permissions/requestApproval',
]);

const IGNORED_NOTIFICATIONS = new Set([
  'account/updated',
  'remoteControl/status/changed',
]);

const CONTROL_TIMEOUT_MS = 30000;

export class CodexClient extends EventEmitter {
  constructor({ approvalHandler } = {}) {
    super();
    this.approvalHandler = approvalHandler;
    this.child = null;
    this.nextId = 1;
    this.pending = new Map(); // id -> { resolve, reject, method }
    this.dead = true;
    this.initialized = false;
    this.startPromise = null;
    this.stdoutBuf = '';
  }

  /** Spawn the app-server if needed and perform the initialize handshake. */
  async ensureReady() {
    if (this.startPromise) await this.startPromise;
    if (this.dead || !this.child) await this.start();
    if (!this.initialized) await this.initialize();
  }

  start() {
    if (!this.dead && this.child) return Promise.resolve();
    if (this.startPromise) return this.startPromise;

    this.startPromise = new Promise((resolve, reject) => {
      logInfo(`spawning codex engine: ${config.codexBin} app-server --stdio`);
      const child = spawn(config.codexBin, ['app-server', '--stdio'], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env },
      });
      this.child = child;
      this.dead = false;
      this.initialized = false;
      this.stdoutBuf = '';

      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => this._onStdout(chunk));

      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk) => {
        const line = chunk.trim();
        if (line) logInfo('[codex]', line);
      });

      child.on('error', (err) => {
        this.dead = true;
        reject(err);
      });

      child.on('exit', (code, signal) => {
        const wasAlive = !this.dead;
        this.dead = true;
        this.initialized = false;
        const err = new Error(
          `codex app-server exited (code=${code}, signal=${signal ?? 'none'})`
        );
        for (const [, p] of this.pending) p.reject(err);
        this.pending.clear();
        if (wasAlive) this.emit('disconnected', { code, signal });
      });

      child.stdin.on('error', () => {
        /* broken pipe handled by exit */
      });

      resolve();
    }).finally(() => {
      this.startPromise = null;
    });

    return this.startPromise;
  }

  async initialize() {
    const result = await this.request(
      'initialize',
      { clientInfo: { name: 'ai-execution-runtime', version: '0.1.0' } },
      { timeoutMs: CONTROL_TIMEOUT_MS }
    );
    this._send({ jsonrpc: '2.0', method: 'initialized' });
    this.initialized = true;
    logInfo('codex engine initialized', JSON.stringify(result ?? {}));
    return result;
  }

  /**
   * Send a JSON-RPC request and await its response.
   * `timeoutMs: null` disables the client-side timeout (used for exec calls
   * whose lifetime is governed by the engine's own timeoutMs parameter).
   */
  request(method, params, { timeoutMs = CONTROL_TIMEOUT_MS } = {}) {
    if (this.dead) {
      return Promise.reject(new Error('codex app-server is not running'));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const entry = { resolve, reject, method };
      if (timeoutMs !== null && timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          if (this.pending.delete(id)) {
            reject(new Error(`codex request timed out: ${method}`));
          }
        }, timeoutMs);
        entry.timer.unref?.();
      }
      this.pending.set(id, entry);
      try {
        this._send({ jsonrpc: '2.0', id, method, params });
      } catch (err) {
        clearTimeout(entry.timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  sendNotification(method, params) {
    this._send({ jsonrpc: '2.0', method, ...(params ? { params } : {}) });
  }

  dispose() {
    try {
      this.child?.stdin?.end();
    } catch {
      /* ignore */
    }
    try {
      this.child?.kill('SIGTERM');
    } catch {
      /* ignore */
    }
    this.child = null;
    this.dead = true;
    this.initialized = false;
  }

  // ---------------------------------------------------------------- internal

  _send(obj) {
    if (!this.child || this.child.stdin.destroyed) {
      throw new Error('codex app-server stdin is not writable');
    }
    this.child.stdin.write(JSON.stringify(obj) + '\n');
  }

  _onStdout(chunk) {
    this.stdoutBuf += chunk;
    let idx;
    while ((idx = this.stdoutBuf.indexOf('\n')) >= 0) {
      const line = this.stdoutBuf.slice(0, idx).trim();
      this.stdoutBuf = this.stdoutBuf.slice(idx + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        logError('unparseable line from codex:', line.slice(0, 300));
        continue;
      }
      this._dispatch(msg);
    }
  }

  _dispatch(msg) {
    if (!msg || typeof msg !== 'object') return;

    // Server -> client request (approvals etc.)
    if (msg.id !== undefined && msg.id !== null && msg.method) {
      this._onServerRequest(msg);
      return;
    }

    // Response to one of our requests
    if (msg.id !== undefined && msg.id !== null) {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) {
        entry.reject(
          new Error(
            `codex error (${entry.method}): ${msg.error.message ?? JSON.stringify(msg.error)}`
          )
        );
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    // Notification
    if (msg.method) {
      this._onNotification(msg.method, msg.params ?? {});
    }
  }

  _onNotification(method, params) {
    switch (method) {
      case 'command/exec/outputDelta':
      case 'process/outputDelta': {
        const handle = params.processId ?? params.processHandle;
        let buffer = Buffer.alloc(0);
        try {
          buffer = Buffer.from(params.deltaBase64 ?? '', 'base64');
        } catch {
          /* ignore malformed chunk */
        }
        this.emit('outputDelta', {
          processId: handle,
          stream: params.stream === 'stderr' ? 'stderr' : 'stdout',
          buffer,
          capReached: !!params.capReached,
        });
        return;
      }
      case 'process/exited':
        this.emit('processExited', params);
        return;
      default:
        if (!IGNORED_NOTIFICATIONS.has(method)) {
          logInfo('[codex:notify]', method);
        }
    }
  }

  async _onServerRequest(msg) {
    const { id, method, params } = msg;
    if (APPROVAL_METHODS.has(method)) {
      let result;
      try {
        result =
          (await this.approvalHandler?.(method, params)) ?? {
            decision: { denied: { rejection: 'no approval handler configured' } },
          };
      } catch (err) {
        result = {
          decision: { denied: { rejection: String(err?.message ?? err) } },
        };
      }
      logInfo(`approval request ${method} -> ${JSON.stringify(result)}`);
      this._send({ jsonrpc: '2.0', id, result });
      return;
    }
    // Never silently approve anything we do not explicitly handle.
    this._send({
      jsonrpc: '2.0',
      id,
      error: {
        code: -32601,
        message: `AI Execution Runtime does not handle server request: ${method}`,
      },
    });
  }
}
