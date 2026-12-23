import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerAppResource, registerAppTool } from '@modelcontextprotocol/ext-apps/server';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod/v4';
import { getMcpSession, getTenantPermissionProfile, registerMcpSession, setTenantPermissionProfile } from './sessionRegistry.js';
import { TASK_STATUSES, config } from '../config.js';
import { logOp, redact } from '../logger.js';
import { execCommand } from '../tools/execCommand.js';
import { writeStdin } from '../tools/writeStdin.js';
import { applyPatch } from '../tools/applyPatch.js';
import {
  taskList,
  taskGet,
  taskOutput,
  taskCancel,
} from '../tools/taskTools.js';

const obj = (shape) =>
  typeof z.looseObject === 'function' ? z.looseObject(shape) : z.object(shape);

const statusEnum = z.enum(TASK_STATUSES);
const TASK_DASHBOARD_URI = 'ui://ai-execution-runtime/tasks-v7.html';
// MCP App resource URIs are cache keys in ChatGPT. Bump this when the UI
// HTML/JS changes so the host cannot keep rendering an older cached bundle.
const PERMISSION_UI_URI = 'ui://ai-execution-runtime/permissions-v4.html';
// Views are single-file HTML with the MCP Apps SDK bundled inline (no CDN),
// built by scripts/build-ui.mjs from ui-src/.
const UI_PREFS = { prefersBorder: true };
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TASK_DASHBOARD_HTML = path.join(__dirname, '..', '..', 'public', 'task-app.html');
const PERMISSION_UI_HTML = path.join(__dirname, '..', '..', 'public', 'permission-app.html');

const outputLimitSchema = obj({
  cap_bytes: z.number(),
  stdout_bytes: z.number(),
  stderr_bytes: z.number(),
});

const errorSchema = obj({
  code: z.string(),
  message: z.string(),
});

const approvalSchema = obj({
  scope: z.string(),
  reason: z.string(),
  required_param: z.string().optional(),
  granted_value: z.string().optional(),
  config_flag: z.string().nullable().optional(),
});

const execResultSchema = obj({
  task_id: z.string().nullable(),
  session_id: z.string().nullable(),
  status: statusEnum,
  stdout: z.string(),
  stderr: z.string(),
  exit_code: z.number().nullable(),
  duration_ms: z.number(),
  truncated: z.boolean(),
  output_limit: outputLimitSchema.nullable(),
  cwd: z.string().optional(),
  sandbox: z.string().nullable().optional(),
  network: z.boolean().optional(),
  timed_out: z.boolean().optional(),
  error: errorSchema.optional(),
  approval: approvalSchema.optional(),
  cancel_reason: z.string().nullable().optional(),
});

const PERMISSION_REJECTION_CODES = new Set([
  'session_permission_limit',
  'session_network_permission_denied',
  'network_isolation_unavailable_in_full_access',
]);

export const SERVER_INSTRUCTIONS = [
  'Unified Permission Prompt Protocol (ChatGPT, Gemini, Claude):',
  '0. Always call permission_get before assuming restricted permissions (read_only/workspace_write) or asking the user to escalate/approve full_access. The tenant profile may already grant full_access, network=true, and alwaysAllow=true; omit sandbox when you want to inherit the saved profile.',
  '1. Never escalate mode, sandbox, network, or alwaysAllow silently. Always obtain explicit user confirmation first.',
  '2. There is no server-side Permission UI tool. When asking about or changing tenant permissions (permission_set), DO NOT look for a UI tool and DO NOT output a fenced plaintext code block. Use your host app native question/choice tool if available, or a compact plain bullet list. ALWAYS include EXACTLY these 4 fixed fields in this order (never add, remove, or drop any field):',
  '   - mode: plan | build',
  '   - sandbox: read_only | workspace_write | full_access',
  '   - network: true | false',
  '   - alwaysAllow: true | false',
  '3. When a task returns status="awaiting_approval", ask using your host app native question/choice tool (or a compact plain bullet list if unsupported — never a fenced code block) with exactly 2 choices:',
  '   - Approve once (call permission_approve with task_id, expected_version; add confirm_high_risk=true for full_access)',
  '   - Deny (call permission_deny with task_id, expected_version)',
  '4. Server policy (ALLOW_FULL_ACCESS, ALLOW_NETWORK_ACCESS, Plan Mode read-only rules) is strictly authoritative and cannot be bypassed.',
].join('\n');

export function formatApprovalPrompt(result, args = {}) {
  if (!result || typeof result !== 'object') return null;

  if (result.status === 'awaiting_approval') {
    const lines = [
      'YÊU CẦU CẤP QUYỀN THỰC THI (awaiting_approval)',
    ];
    if (result.task_id) lines.push(`task_id: ${result.task_id}`);
    if (typeof result.version === 'number') lines.push(`expected_version: ${result.version}`);
    if (result.sandbox) lines.push(`sandbox: ${result.sandbox}`);
    if (typeof result.network === 'boolean') lines.push(`network: ${result.network}`);
    if (result.cwd) lines.push(`cwd: ${result.cwd}`);
    if (typeof args?.command === 'string') {
      lines.push(`command: ${redact(args.command)}`);
    } else if (typeof args?.patch === 'string') {
      lines.push('action: apply_patch');
    }
    const reason = result.approval?.reason || (typeof result.error === 'string' ? result.error : result.error?.message);
    if (reason) lines.push(`reason: ${reason}`);
    lines.push('---');
    const confirmNote = result.sandbox === 'full_access' ? ', confirm_high_risk=true' : '';
    lines.push('Hành động: mở thẳng thẻ chọn của app (không in code block) với 2 lựa chọn:');
    lines.push(`- Approve once -> permission_approve(task_id, expected_version${confirmNote}) sau khi kiểm tra task_get`);
    lines.push('- Deny -> permission_deny(task_id, expected_version)');
    return lines.join('\n');
  }

  const errorCode = result.error?.code;
  if (result.status === 'rejected' && PERMISSION_REJECTION_CODES.has(errorCode)) {
    const lines = [
      `BỊ CHẶN BỞI QUYỀN HIỆN TẠI (${errorCode})`,
      `reason: ${result.error?.message || errorCode}`,
    ];
    if (args?.sandbox) lines.push(`requested_sandbox: ${args.sandbox}`);
    if (typeof args?.network === 'boolean') lines.push(`requested_network: ${args.network}`);
    if (args?.cwd) lines.push(`cwd: ${args.cwd}`);
    if (typeof args?.command === 'string') lines.push(`command: ${redact(args.command)}`);
    lines.push('---');
    lines.push('Bước tiếp theo: gọi permission_get để xem profile/giới hạn hiện tại.');
    lines.push('Hành động: mở thẳng thẻ chọn của app (không in code block) với đúng 4 mục cố định trước khi gọi permission_set:');
    lines.push('1. mode: plan | build');
    lines.push('2. sandbox: read_only | workspace_write | full_access');
    lines.push('3. network: true | false');
    lines.push('4. alwaysAllow: true | false');
    return lines.join('\n');
  }

  return null;
}

function toCallResult(res, args) {
  const prompt = formatApprovalPrompt(res.result, args);
  const text = prompt
    ? `${prompt}\n\n${JSON.stringify(res.result, null, 2)}`
    : JSON.stringify(res.result, null, 2);
  return {
    content: [{ type: 'text', text }],
    structuredContent: res.result,
    isError: !!res.isError,
  };
}

async function guard(name, ctx, args, fn) {
  const started = Date.now();
  const audit = (res, errCode) =>
    logOp({
      tool: name,
      tenant: ctx.tenant,
      mcp_session: ctx.mcpSession,
      task_id: res?.result?.task_id ?? null,
      status: res?.result?.status ?? errCode ?? null,
      exit_code: res?.result?.exit_code ?? null,
      isError: !!(res?.isError ?? true),
      duration_ms: Date.now() - started,
      command:
        typeof args?.command === 'string'
          ? redact(args.command)
          : typeof args?.patch === 'string'
            ? 'apply_patch'
            : typeof args?.task_id === 'string'
              ? `task:${args.task_id.slice(0, 18)}`
              : undefined,
    });
  try {
    const res = await fn();
    audit(res);
    return toCallResult(res, args);
  } catch (err) {
    audit(null, 'internal_error');
    const result = {
      task_id: null,
      session_id: null,
      status: 'failed',
      stdout: '',
      stderr: '',
      exit_code: null,
      duration_ms: 0,
      truncated: false,
      output_limit: null,
      error: { code: 'internal_error', message: String(err?.message ?? err) },
    };
    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      structuredContent: result,
      isError: true,
    };
  }
}

/**
 * Build one MCP server instance per HTTP session. The tenant is bound at
 * construction time so every tool call is automatically scoped (§6).
 */
export function createMcpServer({ taskManager: tm, tenant, mcpSession, createdBy = null }) {
  // Stateless MCP requests receive a fresh transport session for every call.
  // Use the authenticated principal when available, otherwise the tenant
  // boundary (the bearer token is tenant-scoped but has no user identity).
  // This keeps task control stable across requests without crossing tenants.
  const controlIdentity = createdBy
    ? `principal:${tenant}:${createdBy}`
    : `tenant:${tenant}`;
  const ctx = { tenant, mcpSession, createdBy, controlIdentity };
  // Permission App calls may arrive on a separate MCP transport session.
  // Keep the profile tenant-scoped so UI and execution tools share one source.
  registerMcpSession(ctx, { sandbox: config.sandboxDefault, network: config.networkAccess });
  const server = new McpServer(
    { name: 'VPS', version: '0.1.0' },
    { capabilities: { resources: {}, tools: {} }, instructions: SERVER_INSTRUCTIONS }
  );

  if (config.enableMcpAppUi) {
    // MCP Apps resource. The standalone /ui dashboard remains available, while
    // compatible hosts (including ChatGPT) can render this resource inline.
    //
    // ChatGPT caches tool metadata — and therefore the resource URI — per
    // conversation. A conversation opened before a URI bump would still ask for
    // the retired URI, get "resource not found", and render a blank frame. Every
    // historical URI is therefore registered as an alias serving the current
    // single-file HTML.
    const TASK_URIS = [
      TASK_DASHBOARD_URI,
      // Prior AI Execution Runtime URIs: keep existing chats rendering.
      // v4 served a diagnostic probe page — still aliased so an old cached meta
      // resolves, but it now receives the real dashboard HTML.
      'ui://ai-execution-runtime/tasks-v6.html',
      'ui://ai-execution-runtime/tasks-v5.html',
      'ui://ai-execution-runtime/tasks-v4.html',
      'ui://ai-execution-runtime/tasks-v3.html',
      'ui://ai-execution-runtime/tasks-v2.html',
      'ui://ai-execution-runtime/tasks-v1.html',
      // Legacy aliases keep previously-created ChatGPT conversations working.
      'ui://codex-tool-runtime/tasks-v2.html',
      'ui://codex-tool-runtime/tasks.html',
    ];
    const PERMISSION_URIS = [
      PERMISSION_UI_URI,
      // Prior AI Execution Runtime URIs: keep existing chats rendering.
      'ui://ai-execution-runtime/permissions-v3.html',
      'ui://ai-execution-runtime/permissions-v2.html',
      'ui://ai-execution-runtime/permissions-v1.html',
      // Legacy aliases keep previously-created ChatGPT conversations working.
      'ui://codex-tool-runtime/permissions-v4.html',
      'ui://codex-tool-runtime/permissions-v3.html',
      'ui://codex-tool-runtime/permissions-v2.html',
      'ui://codex-tool-runtime/permissions.html',
    ];

    TASK_URIS.forEach((uri, i) => {
      registerAppResource(
        server,
        i === 0 ? 'task-dashboard' : `task-dashboard-legacy-${i}`,
        uri,
        {
          title: 'Task Dashboard',
          description: 'Interactive task dashboard for this VPS, scoped to the authenticated tenant. Shows task list and status, opens task details and stdout/stderr, receives live task updates/output, and can cancel running or queued tasks. It observes the same TaskManager registry as the MCP task tools; it does not create or start commands. Dashboard access is subject to UI authentication/configuration.',
          _meta: { ui: UI_PREFS },
        },
        async () => ({
          contents: [{
            uri,
            mimeType: 'text/html;profile=mcp-app',
            text: await readFile(TASK_DASHBOARD_HTML, 'utf8'),
            _meta: { ui: UI_PREFS },
          }],
        })
      );
    });

    PERMISSION_URIS.forEach((uri, i) => {
      registerAppResource(
        server,
        i === 0 ? 'session-permissions' : `session-permissions-legacy-${i}`,
        uri,
        {
          title: 'Tenant Permission Settings',
          description: 'Interactive VPS Permission UI for the authenticated tenant. Lets the user choose Plan or Build mode and configure the tenant-shared execution profile: sandbox scope (read_only, workspace_write, full_access), network access, and Always Allow. The UI reads/saves through permission_get and permission_set. Settings are shared by sessions in the same tenant, while server policy remains the hard upper bound and can reject unavailable permissions.',
          _meta: { ui: UI_PREFS },
        },
        async () => ({
          contents: [{
            uri,
            mimeType: 'text/html;profile=mcp-app',
            text: await readFile(PERMISSION_UI_HTML, 'utf8'),
            _meta: { ui: UI_PREFS },
          }],
        })
      );
    });

    registerAppTool(
      server,
      'permission_open',
      {
        title: 'Open tenant permission settings',
        description: 'Open/render the interactive Permission UI for the authenticated tenant. The user can configure the tenant-shared Plan/Build mode, sandbox permission (read_only, workspace_write, full_access), network access, and Always Allow. This opens the UI; it does not itself grant permissions or execute a command. The UI loads the current profile with permission_get and saves changes with permission_set. Server-side policy (for example ALLOW_FULL_ACCESS and network policy) is authoritative and cannot be bypassed by the UI.',
        inputSchema: {},
        // Structured output is what the widget template is rendered from.
        outputSchema: {
          opened: z.boolean(),
          session_id: z.string().nullable(),
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
        _meta: {
          ui: { resourceUri: PERMISSION_UI_URI, visibility: ['model', 'app'] },
          'openai/outputTemplate': PERMISSION_UI_URI,
        },
      },
      async () => ({
        content: [{ type: 'text', text: 'Tenant permission settings are open. The UI is scoped to the authenticated tenant.' }],
        structuredContent: { opened: true, session_id: ctx.mcpSession },
      })
    );
  }

  const permissionGetConfig = {
    title: 'Get tenant permission settings',
    description: 'Read the current VPS execution permission profile shared by all MCP sessions in the authenticated tenant: mode (plan/build), sandbox (read_only/workspace_write/full_access), network, and Always Allow. Also returns server-enforced limits/defaults so the assistant can distinguish the saved tenant preference from permissions the server actually permits. Optional session_id targets a session only after validating that it belongs to this tenant. Read-only; does not change permissions.',
    inputSchema: { session_id: z.string().optional() },
    outputSchema: {
      mode: z.enum(['plan', 'build']),
      sandbox: z.enum(['read_only', 'workspace_write', 'full_access']),
      network: z.boolean(),
      alwaysAllow: z.boolean(),
      limits: z.record(z.string(), z.unknown()),
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  };
  const permissionGetHandler = async (args) => {
    const target = args.session_id ? getMcpSession(args.session_id, ctx.tenant) : ctx;
    if (!target) return {
      isError: true,
      content: [{ type: 'text', text: 'Target MCP session was not found, has expired, or belongs to another tenant. Call permission_get without session_id from the target session.' }],
      structuredContent: { error: 'target_session_not_found' },
    };
    const profile = getTenantPermissionProfile(target.tenant);
    const result = {
      ...profile,
      limits: config.enableMcpAppUi
        ? {
            fullAccessAllowed: config.allowFullAccess,
            networkEscalationAllowed: config.allowNetworkAccess,
            defaultSandbox: config.sandboxDefault,
            networkEnabledByServer: config.networkAccess,
          }
        : {
            fullAccessAllowed: config.allowFullAccess,
            networkAllowed: config.networkAccess || config.allowNetworkAccess,
            defaultSandbox: config.sandboxDefault,
            defaultNetworkAccess: config.networkAccess,
          },
    };
    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      structuredContent: result,
    };
  };

  const permissionSetConfig = {
    title: 'Set tenant permissions',
    description: 'Save the VPS execution permission profile shared across the authenticated tenant: mode (plan/build), sandbox (read_only/workspace_write/full_access), network access, and always_allow. Optional session_id must identify a live session belonging to this tenant. IMPORTANT: never escalate mode, sandbox, network, or always_allow silently. Before calling this tool, ALWAYS ask the user for EXACTLY these 4 fixed fields in order (never add, remove, or merge fields): (1) mode: plan | build, (2) sandbox: read_only | workspace_write | full_access, (3) network: true | false, (4) alwaysAllow: true | false. Plan mode is restricted to read_only with network and Always Allow off. Requests that exceed server policy are rejected; this tool cannot enable a server-disabled capability. A successful save changes the tenant profile for subsequent execution requests; it does not retroactively change or approve an already queued task.',
    inputSchema: {
      session_id: z.string().optional(),
      mode: z.enum(['plan', 'build']),
      sandbox: z.enum(['read_only', 'workspace_write', 'full_access']),
      network: z.boolean(),
      always_allow: z.boolean(),
    },
    outputSchema: {
      saved: z.boolean(),
      session_id: z.string().optional(),
      mode: z.enum(['plan', 'build']).optional(),
      sandbox: z.enum(['read_only', 'workspace_write', 'full_access']).optional(),
      network: z.boolean().optional(),
      alwaysAllow: z.boolean().optional(),
      errors: z.array(z.string()).optional(),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  };
  const permissionSetHandler = async (args) => {
    const target = args.session_id ? getMcpSession(args.session_id, ctx.tenant) : ctx;
    if (!target) return {
      isError: true,
      content: [{ type: 'text', text: 'Target MCP session was not found, has expired, or belongs to another tenant. No permission was changed.' }],
      structuredContent: { saved: false, errors: ['target_session_not_found'] },
    };
    const problems = [];
    if (args.mode === 'plan' && (args.sandbox !== 'read_only' || args.network || args.always_allow)) {
      problems.push('Plan Mode is read-only: sandbox must be read_only, network off and Always Allow off.');
    }
    if (args.sandbox === 'full_access' && !config.allowFullAccess) problems.push('Full Access is disabled by server policy (ALLOW_FULL_ACCESS=false).');
    if (args.network && !config.networkAccess && !config.allowNetworkAccess) problems.push('Network escalation is disabled by server policy (ALLOW_NETWORK_ACCESS=false).');
    if (problems.length) return {
      isError: true,
      content: [{ type: 'text', text: problems.join(' ') }],
      structuredContent: { saved: false, errors: problems },
    };
    const updatedProfile = {
      mode: args.mode,
      sandbox: args.sandbox,
      network: args.network,
      alwaysAllow: args.always_allow,
    };
    let profile;
    try {
      profile = setTenantPermissionProfile(target.tenant, updatedProfile);
    } catch (error) {
      const message = `Permission settings were not saved: ${error.message}`;
      return { isError: true, content: [{ type: 'text', text: message }], structuredContent: { saved: false, errors: [message] } };
    }
    const result = { saved: true, scope: 'tenant', session_id: target.mcpSession, ...profile };
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result };
  };

  if (config.enableMcpAppUi) {
    // No resourceUri here: per the MCP Apps docs only the render tool links a
    // widget template. Linking permission_get/set would re-mount the iframe on
    // every round-trip the widget makes to read or save settings.
    registerAppTool(server, 'permission_get', { ...permissionGetConfig, _meta: { ui: { visibility: ['app'] } } }, permissionGetHandler);
    registerAppTool(server, 'permission_set', { ...permissionSetConfig, _meta: { ui: { visibility: ['app'] } } }, permissionSetHandler);
  } else {
    server.registerTool('permission_get', permissionGetConfig, permissionGetHandler);
    server.registerTool('permission_set', permissionSetConfig, permissionSetHandler);
  }

  server.registerTool(
    'exec_command',
    {
      title: 'Execute command on VPS',
      description:
        'Execute a bash -lc shell command on the configured VPS through the Codex execution engine. This is the main tool for inspecting the VPS, reading logs/configuration, running tests/builds, managing permitted processes/services, and carrying out development or operations work within the configured sandbox. ' +
        'Returns structured JSON: {task_id, session_id, status, stdout, stderr, exit_code, duration_ms, truncated, output_limit}. ' +
        'stdout and stderr are separate; a non-zero exit_code means the command failed (stderr explains why). ' +
        'Long-running commands return status="running" with a task_id before they finish — use write_stdin or task_output to fetch more output, task_cancel to stop. ' +
        'Sandbox is selected per command. If sandbox is omitted, the command inherits the saved tenant profile; an explicit lower value such as workspace_write still runs with that lower restriction and does not change the tenant profile. ' +
        'IMPORTANT: Call permission_get first before assuming you lack full_access or asking the user for escalation. workspace_write and read_only run in restricted isolation (NoNewPrivs may be enabled), so sudo cannot elevate and host-level administration may fail. For sudo, /etc, systemd, Docker, or other host-wide administration, explicitly request sandbox=\"full_access\". Full Access remains subject to tenant profile, server policy, and any required approval. ' +
        'Sandbox levels: read_only (inspect only), workspace_write (write within the permitted workspace), and full_access (broader host access; high risk). Effective permission is constrained by both the tenant profile and server policy. If the requested scope exceeds the active profile, the task may return status="awaiting_approval" pending explicit approval via permission_approve or permission_deny; approval is for that exact immutable task request and does not override server policy. ' +
        'Use permission_get to inspect the current profile/limits and request explicit user confirmation in chat before calling permission_set, permission_approve, or permission_deny. ' +
        'Set network:true only when the command needs network/socket access (for example localhost HTTP checks, binding a development server, or package downloads). In workspace_write/read_only, network:false disables networking. Full Access inherently includes network capability: explicitly setting network:false is rejected, and an omitted network flag inherits the Full Access network capability subject to tenant/server policy. Network access is independently controlled by the tenant profile and server policy; when escalation is allowed but not yet authorized, the task can wait for explicit approval. ' + 'For long-running commands, set yield_ms to return promptly, retain task_id, then monitor with task_list/task_get/task_output or write_stdin. Use cwd to select the correct VPS project directory. ' +
        'Note: docker requires sandbox:"full_access" + approval:"granted" (the sandbox drops supplementary groups, so the docker group is unavailable inside it).',
      inputSchema: {
        command: z
          .string()
          .describe('Shell command to run, e.g. "git status", "npm test", "docker ps"'),
        cwd: z.string().optional().describe('Directory on the remote VPS filesystem (default: VPS runtime workspace root)'),
        tty: z
          .boolean()
          .optional()
          .describe('Run in a PTY for interactive programs (output merged into stdout)'),
        stdin: z
          .boolean()
          .optional()
          .describe('Keep stdin open so write_stdin can send input later'),
        timeout_ms: z
          .number()
          .int()
          .optional()
          .describe('Max runtime ms; <=0 disables timeout (default 60000)'),
        yield_ms: z
          .number()
          .int()
          .min(100)
          .max(60000)
          .optional()
          .describe('Max wait before returning with a running task_id (default 5000)'),
        sandbox: z
          .enum(['read_only', 'workspace_write', 'full_access'])
          .optional()
          .describe('Per-command sandbox. Omit to inherit the saved tenant profile. workspace_write/read_only are restricted and sudo cannot elevate there; explicitly choose full_access for sudo or host-level administration. A lower per-command choice does not change the tenant profile.'),
        network: z
          .boolean()
          .optional()
          .describe(
            'Allow network access inside the sandbox (needed to bind localhost ports for app servers / dev servers). Default false.'
          ),
        approval: z
          .literal('granted')
          .optional()
          .describe('User confirmation for sandbox escalation'),
        env: z.record(z.string(), z.string()).optional().describe('Extra env vars'),
        cols: z.number().int().optional().describe('PTY width (with tty=true)'),
        rows: z.number().int().optional().describe('PTY height (with tty=true)'),
        output_limit_bytes: z.number().int().optional().describe('Per-stream output cap'),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => guard('exec_command', ctx, args, () => execCommand(tm, args, ctx))
  );

  server.registerTool(
    'write_stdin',
    {
      title: 'Control VPS task / poll output',
      description:
        'Continue/control an EXISTING exec_command task running on the connected remote VPS; this tool never starts a new process. The task registry belongs to this VPS runtime. Sessions in the same tenant may read/poll task output, but sending stdin, resizing its PTY, or terminating it is restricted to the task-owning MCP session. ' +
        'Returns NEW stdout/stderr using a per-MCP-session cursor. ' +
        'Actions: "write" (send data to stdin), "resize" (PTY resize, tty tasks), "terminate" (cancel), "poll" (default — just fetch new output). ' +
        'If the task already ended you still get any unread output plus the final exit_code.',
      inputSchema: {
        task_id: z.string().describe('task_id returned by exec_command'),
        expected_version: z.number().int().optional().describe('Optional optimistic concurrency guard for control actions'),
        data: z.string().optional().describe('Text to send to stdin (action="write")'),
        action: z
          .enum(['write', 'resize', 'poll', 'terminate'])
          .optional()
          .describe('Defaults to "write" when data is provided, otherwise "poll"'),
        cols: z.number().int().optional().describe('New PTY columns (action="resize")'),
        rows: z.number().int().optional().describe('New PTY rows (action="resize")'),
        close_stdin: z.boolean().optional().describe('Close stdin after writing'),
        wait_ms: z
          .number()
          .int()
          .min(0)
          .max(10000)
          .optional()
          .describe('Wait up to this long for new output (default 1000)'),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => guard('write_stdin', ctx, args, () => writeStdin(tm, args, ctx))
  );

  server.registerTool(
    'apply_patch',
    {
      title: 'Apply patch on VPS files',
      description:
        'Create, edit, move, or delete files in the connected VPS project/workspace using Codex\'s native apply-patch mechanism (not a general shell command). Use this for precise source-code and configuration changes after inspecting the relevant files. The patch must use the format: ' +
        '"*** Begin Patch" / "*** Add File: path" / "*** Update File: path" with @@ context hunks / "*** End Patch". ' +
        'Returns {success, status: applied|rejected|failed|awaiting_approval, stdout, stderr, files_changed[], error}. ' +
        'success=true only when Codex actually wrote the changes to disk.',
      inputSchema: {
        patch: z.string().describe('Full patch text (Begin Patch ... End Patch)'),
        cwd: z.string().optional().describe('Working directory (default: workspace root)'),
        sandbox: z
          .enum(['read_only', 'workspace_write', 'full_access'])
          .optional()
          .describe('Sandbox policy (default workspace_write)'),
        approval: z.literal('granted').optional().describe('User confirmation for escalation'),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => guard('apply_patch', ctx, args, () => applyPatch(tm, args, ctx))
  );

  if (config.enableMcpAppUi) {
    registerAppTool(
      server,
      'task_dashboard_open',
      {
        title: 'Open VPS Task Dashboard',
        description:
          'Open/render the interactive Task Dashboard for this VPS and authenticated tenant. The dashboard displays tenant-scoped tasks, details and output, and provides controls allowed by the owning session. Opening the dashboard does not create, start, or modify a task. Use task_list to query task data without opening the UI.',
        inputSchema: {},
        outputSchema: {
          opened: z.boolean(),
          session_id: z.string().nullable(),
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
        // Keep the render tool contract identical to permission_open. The SDK
        // maps ui.resourceUri to the canonical ui/resourceUri MCP Apps key.
        _meta: {
          ui: { resourceUri: TASK_DASHBOARD_URI, visibility: ['model', 'app'] },
          'openai/outputTemplate': TASK_DASHBOARD_URI,
        },
      },
      async () => ({
        content: [{ type: 'text', text: 'The tenant-scoped Task Dashboard is open.' }],
        structuredContent: { opened: true, session_id: ctx.mcpSession },
      })
    );

    // Diagnostic beacon for the embedded view. The iframe calls this over
    // postMessage (View -> Host -> MCP) at each load/handshake stage, so the
    // server log shows exactly how far the widget got even when the host UI
    // only shows "We couldn't load this app". Not intended for model use.
    server.registerTool(
      'ui_probe',
      {
        title: 'UI handshake probe (internal)',
        description:
          'Internal diagnostic used by the embedded dashboard view to report its load/handshake stage (load, initialized-sent, init-resp, req:*, notif:*). The model should never call this tool; ignore it.',
        inputSchema: {
          stage: z.string().describe('Probe stage identifier'),
          detail: z.string().optional().describe('Optional stage detail'),
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        _meta: { ui: { visibility: ['model', 'app'] } },
      },
      async (args) => {
        console.log(`[ui-probe] stage=${args.stage}${args.detail ? ' detail=' + args.detail : ''}`);
        return {
          content: [{ type: 'text', text: 'ok' }],
          structuredContent: { ok: true },
        };
      }
    );
  }

  server.registerTool(
    'task_list',
    {
      title: 'List VPS execution tasks',
      description:
        'List tasks running on this VPS from the shared tenant-scoped execution registry, including task_id, status, command summary, duration, exit_code, owner session, last modifier and timestamps. All MCP sessions authenticated to the same tenant can discover/monitor each other’s tasks; shared visibility does not automatically grant control of another session’s process. ' +
        'session_filter accepts all, mine, or a specific owner_session_id. ' +
        'Use this to check on long-running work without polling write_stdin.',
      inputSchema: {
        status: statusEnum.optional().describe('Filter by status'),
        limit: z.number().int().optional().describe('Max items (default 50)'),
        session_filter: z.string().optional().describe('all, mine, or a specific owner_session_id'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async (args) => guard('task_list', ctx, args, () => taskList(tm, args, ctx))
  );

  server.registerTool(
    'task_get',
    {
      title: 'Get VPS task details',
      description:
        'Read full metadata for a task running on this VPS in the same tenant: owner session, last modifier, created_by (when authenticated), optimistic-concurrency version, status, command/cwd, requested sandbox/network context, timestamps, exit_code and output previews. Use this before approving or controlling a task so you act on its current status/version. Read-only; does not expose unrestricted host files.',
      inputSchema: { task_id: z.string() },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async (args) => guard('task_get', ctx, args, () => taskGet(tm, args, ctx))
  );

  server.registerTool(
    'task_output',
    {
      title: 'Fetch VPS task output (incremental)',
      description:
        'Read stdout and stderr from a task running on this VPS incrementally from byte offsets (normally only bytes not previously read are returned). ' +
        'Omit offsets to read everything not yet returned by this tool; pass wait_ms to block briefly for new output. ' +
        'Returns final exit_code once the task ends.',
      inputSchema: {
        task_id: z.string(),
        stdout_offset: z.number().int().optional().describe('Read stdout from this byte offset'),
        stderr_offset: z.number().int().optional().describe('Read stderr from this byte offset'),
        wait_ms: z
          .number()
          .int()
          .min(0)
          .max(10000)
          .optional()
          .describe('Wait up to this many ms for new output while running'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async (args) => guard('task_output', ctx, args, () => taskOutput(tm, args, ctx))
  );

  server.registerTool(
    'task_cancel',
    {
      title: 'Cancel a VPS task',
      description:
        'Request termination of a running/queued task on this VPS (SIGTERM through the Codex task manager). The MCP task tool permits cancellation only from the authenticated task owner (principal or tenant identity); another tenant cannot inspect or cancel it. Pass expected_version when available to prevent acting on stale task details. Does not undo changes already made by the process.',
      inputSchema: {
        task_id: z.string(),
        expected_version: z.number().int().optional().describe('Cancel only if the task is still at this version'),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    async (args) => guard('task_cancel', ctx, args, () => taskCancel(tm, args, ctx))
  );

  server.registerTool(
    'permission_approve',
    {
      title: 'Approve a pending permission request',
      description: 'Approve one specific pending execution request on this VPS in the authenticated tenant. Approval is bound to that task_id, its immutable command/request and expected_version; inspect task_get first and never approve a different or stale request. For full_access, confirm_high_risk=true is required. Approval releases only that pending task to run and never overrides hard server policy (including ALLOW_FULL_ACCESS/network restrictions).',
      inputSchema: { task_id: z.string(), expected_version: z.number().int(), confirm_high_risk: z.boolean().optional().describe('Required true when approving full_access.') },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
    },
    async (args) => guard('permission_approve', ctx, args, async () => {
      const task = tm.get(args.task_id, ctx.tenant);
      if (!task) return { isError: true, result: { task_id: args.task_id, status: 'failed', error: { code: 'task_not_found', message: 'Approval request not found in this tenant.' } } };
      const decision = await tm.decideApproval(task, { decision: 'approve', actorSession: ctx.controlIdentity, expectedVersion: args.expected_version, confirmHighRisk: args.confirm_high_risk === true });
      return { isError: !decision.ok, result: { task_id: task.task_id, status: task.status, version: task.version, ...decision } };
    })
  );

  server.registerTool(
    'permission_deny',
    {
      title: 'Deny a pending permission request',
      description: 'Deny one specific pending execution request in the authenticated tenant, bound to task_id and expected_version. Denial prevents that queued command from executing; inspect task_get first to ensure this is the intended request. Does not change the tenant-wide permission profile.',
      inputSchema: { task_id: z.string(), expected_version: z.number().int() },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async (args) => guard('permission_deny', ctx, args, async () => {
      const task = tm.get(args.task_id, ctx.tenant);
      if (!task) return { isError: true, result: { task_id: args.task_id, status: 'failed', error: { code: 'task_not_found', message: 'Approval request not found in this tenant.' } } };
      const decision = await tm.decideApproval(task, { decision: 'deny', actorSession: ctx.controlIdentity, expectedVersion: args.expected_version });
      return { isError: !decision.ok, result: { task_id: task.task_id, status: task.status, version: task.version, ...decision } };
    })
  );

  return server;
}
