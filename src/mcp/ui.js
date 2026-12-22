import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../config.js';
import { logInfo } from '../logger.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const INDEX_HTML = path.join(__dirname, '..', '..', 'public', 'index.html');

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/**
 * MCP App UI: dashboard REST + SSE over the SAME TaskManager registry used by
 * the MCP tools. Read-only + cancel — this surface can never start processes.
 */
export function mountUi(app, tm) {
  const uiTenant = config.uiTenant;
  const requireAuth = (req, res, next) => {
    if (config.uiToken) {
      const token =
        req.query?.token ||
        req.headers['x-ui-token'] ||
        (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      if (token === config.uiToken) return next();
      res.status(401).json({ error: 'unauthorized' });
      return;
    }
    const addr = req.socket.remoteAddress || '';
    // A reverse proxy (including Cloudflare Tunnel) connects over loopback,
    // so socket.remoteAddress alone is not a safe local-only boundary. Treat
    // requests carrying proxy client-IP headers as remote and deny dashboard
    // access unless a separate UI_TOKEN is configured above.
    const proxied = Boolean(
      req.headers['cf-connecting-ip'] ||
      req.headers['true-client-ip'] ||
      req.headers['x-forwarded-for'] ||
      req.headers['x-real-ip']
    );
    if (LOOPBACK.has(addr) && !proxied) return next();
    res.status(403).json({
      error: 'forbidden: dashboard is local-only (set UI_TOKEN to allow authenticated remote access)',
    });
  };

  app.get('/ui/api/health', requireAuth, (req, res) => {
    res.json({
      status: 'ok',
      engine: 'up',
      tasks_total: tm.list({ tenant: uiTenant, limit: 100000 }).length,
      tasks_running: tm.runningCount(uiTenant),
      tenant: uiTenant,
      tunnel_id: config.tunnelId,
      sandbox_default: config.sandboxDefault,
    });
  });

  app.get('/ui/api/tasks', requireAuth, (req, res) => {
    const items = tm.list({
      tenant: uiTenant,
      status: typeof req.query.status === 'string' && req.query.status !== 'all'
        ? req.query.status
        : undefined,
      limit: Number(req.query.limit) || 200,
    });
    res.json({ count: items.length, running: tm.runningCount(uiTenant), tasks: items });
  });

  app.get('/ui/api/tasks/:id', requireAuth, (req, res) => {
    const task = tm.get(req.params.id, uiTenant);
    if (!task) return res.status(404).json({ error: 'task_not_found' });
    res.json(tm.publicView(task));
  });

  app.get('/ui/api/tasks/:id/output', requireAuth, async (req, res) => {
    const task = tm.get(req.params.id, uiTenant);
    if (!task) return res.status(404).json({ error: 'task_not_found' });
    const read = await tm.readNew(task, {
      stdoutOffset:
        req.query.stdout_offset !== undefined
          ? Number(req.query.stdout_offset)
          : undefined,
      stderrOffset:
        req.query.stderr_offset !== undefined
          ? Number(req.query.stderr_offset)
          : undefined,
      waitMs: Number(req.query.wait) || 0,
    });
    res.json({
      task_id: task.task_id,
      status: task.status,
      exit_code: task.status === 'running' ? null : task.exit_code,
      duration_ms: task.started_ts && task.status === 'running'
        ? Date.now() - task.started_ts
        : task.duration_ms,
      truncated: task.truncated,
      ...read,
    });
  });

  app.post('/ui/api/tasks/:id/cancel', requireAuth, async (req, res) => {
    const task = tm.get(req.params.id, uiTenant);
    if (!task) return res.status(404).json({ error: 'task_not_found' });
    if (task.status !== 'running' && task.status !== 'queued') {
      return res.json({ ok: true, already_ended: true, status: task.status });
    }
    await tm.cancel(task, { reason: 'cancelled_via_ui' });
    res.json({ ok: true, status: task.status, exit_code: task.exit_code });
  });

  // Live events (SSE): controlled UI polling, independent of ChatGPT.
  app.get('/ui/api/events', requireAuth, (req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(`event: hello\ndata: ${JSON.stringify({ ts: Date.now() })}\n\n`);

    let buffer = new Map();
    let flushTimer = null;
    const flush = () => {
      flushTimer = null;
      for (const [, payload] of buffer) {
        res.write(`event: task_output\ndata: ${JSON.stringify(payload)}\n\n`);
      }
      buffer = new Map();
    };

    const onOutput = (payload) => {
      if (payload.tenant !== uiTenant) return;
      // Coalesce per-task output chunks to keep the stream light.
      const prev = buffer.get(payload.task_id);
      if (prev) {
        prev.text += payload.text;
        prev.cap_reached = prev.cap_reached || payload.cap_reached;
      } else {
        buffer.set(payload.task_id, { ...payload });
      }
      if (!flushTimer) flushTimer = setTimeout(flush, 300);
    };
    const onUpdate = (view) => {
      if (view.tenant !== uiTenant) return;
      res.write(`event: task_updated\ndata: ${JSON.stringify(view)}\n\n`);
    };

    tm.on('task_output', onOutput);
    tm.on('task_updated', onUpdate);

    const heartbeat = setInterval(() => res.write(': hb\n\n'), 15000);

    req.on('close', () => {
      clearInterval(heartbeat);
      if (flushTimer) clearTimeout(flushTimer);
      tm.off('task_output', onOutput);
      tm.off('task_updated', onUpdate);
      logInfo('UI event stream closed');
    });
  });

  app.get(['/', '/ui'], requireAuth, (req, res) => {
    res.sendFile(INDEX_HTML);
  });
}
