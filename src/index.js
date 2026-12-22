#!/usr/bin/env node
import { config } from './config.js';
import { logInfo, logError } from './logger.js';
import { CodexClient } from './engine/codexClient.js';
import { TaskManager } from './tasks/taskManager.js';
import { createHttpApp } from './mcp/http.js';
import { validateAuthConfiguration } from './mcp/auth.js';
import { createOAuthService } from './mcp/oauth.js';

let taskManager = null;

/**
 * Approval interception: never silently approve anything Codex asks for.
 * Best-effort correlation to the running task; if the task pre-escalated
 * (approval:"granted" + config flag), approve - otherwise deny and surface
 * awaiting_approval to ChatGPT.
 */
async function approvalHandler(method, params) {
  const deny = {
    decision: {
      denied: {
        rejection:
          'AI Execution Runtime: permission escalation requires explicit approval via the MCP tool (approval:"granted")',
      },
    },
  };
  if (!taskManager) return deny;

  const argv = Array.isArray(params?.command) ? params.command.join('\n ') : null;
  let task = null;
  if (argv) {
    for (const t of taskManager.tasks.values()) {
      if (
        (t.status === 'running' || t.status === 'queued') &&
        Array.isArray(t.argv) &&
        t.argv.join('\n ') === argv
      ) {
        task = t;
        break;
      }
    }
  }

  if (!task) {
    logInfo(`unmatched ${method} approval request; denying`);
    return deny;
  }

  if (task.approvalGranted) return { decision: 'approved' };

  task.status = 'awaiting_approval';
  task.approval = {
    source: 'codex_engine',
    method,
    scope: task.sandboxEffective ?? task.sandbox,
    reason:
      params?.reason ||
      'Codex requested additional permission for this command',
    required_param: 'approval',
    granted_value: 'granted',
    config_flag: task.sandboxEffective === 'full_access' ? 'ALLOW_FULL_ACCESS' : null,
  };
  task.ended_at = new Date().toISOString();
  task.duration_ms = task.started_ts ? Date.now() - task.started_ts : 0;
  task._approvalResolve?.(task.approval);
  taskManager.emit('task_updated', taskManager.publicView(task));
  return deny;
}

function banner(port) {
  const lines = [
    '',
    '==============================================================',
    '  AI Execution Runtime is up',
    `  MCP endpoint : http://${config.host}:${port}/mcp`,
    `  Dashboard    : http://${config.host}:${port}/ui`,
    `  Sandbox      : default=${config.sandboxDefault}, network=${config.networkAccess}, full_access=${config.allowFullAccess ? 'allowed (with approval)' : 'denied'}`,
    `  Workspace    : ${config.workspaceRoot}`,
    '',
    '  Connect via OpenAI Secure MCP Tunnel:',
    '    export CONTROL_PLANE_API_KEY="sk-..."',
    '    tunnel-client init --profile ai-execution-runtime \\',
    `      --tunnel-id ${config.tunnelId} \\`,
    `      --mcp-server-url http://127.0.0.1:${port}/mcp`,
    '    tunnel-client run --profile ai-execution-runtime',
    '==============================================================',
    '',
  ];
  console.log(lines.join('\n'));
}

async function main() {
  validateAuthConfiguration(config);
  const oauthService = createOAuthService(config);
  await oauthService.load();
  const client = new CodexClient({ approvalHandler });
  await client.ensureReady();

  taskManager = new TaskManager(client);

  const app = createHttpApp({ taskManager, oauthService });
  const server = app.listen(config.port, config.host, () => {
    banner(config.port);
    logInfo(`MCP server listening on http://${config.host}:${config.port}`);
  });

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logInfo(`received ${signal}; shutting down`);
    try {
      taskManager._saveSnapshot();
    } catch {
      /* ignore */
    }
    server.close(() => {});
    client.dispose();
    setTimeout(() => process.exit(0), 500).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  process.on('uncaughtException', (err) => {
    logError('uncaughtException:', err?.stack ?? err);
  });
  process.on('unhandledRejection', (err) => {
    logError('unhandledRejection:', err);
  });
}

main().catch((err) => {
  logError('fatal startup error:', err?.stack ?? err);
  process.exit(1);
});
