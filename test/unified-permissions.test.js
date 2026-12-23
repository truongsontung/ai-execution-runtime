import test from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config.js';
import { createMcpServer, formatApprovalPrompt, SERVER_INSTRUCTIONS } from '../src/mcp/server.js';

function dummyTaskManager() {
  return {
    get: () => null,
    list: () => [],
    decideApproval: async () => ({ ok: false, error: { code: 'task_not_found', message: 'not found' } }),
  };
}

test('ENABLE_MCP_APP_UI=false hides App UI tools and exposes permission_get/permission_set as standard tools', async () => {
  const prevUi = config.enableMcpAppUi;
  const prevFull = config.allowFullAccess;
  const prevNet = config.networkAccess;
  const prevAllowNet = config.allowNetworkAccess;
  config.enableMcpAppUi = false;
  config.allowFullAccess = false;
  config.networkAccess = false;
  config.allowNetworkAccess = false;

  try {
    const server = createMcpServer({
      taskManager: dummyTaskManager(),
      tenant: 'unified-perm-test-off',
      mcpSession: 'sess-off-1',
    });
    const tools = server._registeredTools;

    assert.ok(tools.permission_get, 'permission_get should be registered');
    assert.ok(tools.permission_set, 'permission_set should be registered');
    assert.equal(tools.permission_get._meta?.ui?.visibility, undefined);
    assert.equal(tools.permission_set._meta?.ui?.visibility, undefined);
    assert.equal(tools.permission_open, undefined);
    assert.equal(tools.task_dashboard_open, undefined);
    assert.equal(tools.ui_probe, undefined);

    const got = await tools.permission_get.handler({});
    assert.equal(got.structuredContent.limits.fullAccessAllowed, false);
    assert.equal(got.structuredContent.limits.networkAllowed, false);
    assert.equal(got.structuredContent.limits.defaultNetworkAccess, false);
    assert.equal(got.structuredContent.limits.networkEnabledByServer, undefined);

    const planInvalid = await tools.permission_set.handler({
      mode: 'plan',
      sandbox: 'workspace_write',
      network: false,
      always_allow: false,
    });
    assert.equal(planInvalid.isError, true);

    const fullBlocked = await tools.permission_set.handler({
      mode: 'build',
      sandbox: 'full_access',
      network: false,
      always_allow: false,
    });
    assert.equal(fullBlocked.isError, true);
    assert.match(fullBlocked.content[0].text, /ALLOW_FULL_ACCESS=false/);

    const netBlocked = await tools.permission_set.handler({
      mode: 'build',
      sandbox: 'workspace_write',
      network: true,
      always_allow: false,
    });
    assert.equal(netBlocked.isError, true);
    assert.match(netBlocked.content[0].text, /ALLOW_NETWORK_ACCESS=false/);

    const valid = await tools.permission_set.handler({
      mode: 'build',
      sandbox: 'read_only',
      network: false,
      always_allow: false,
    });
    assert.equal(valid.isError, undefined);
    assert.equal(valid.structuredContent.saved, true);
    assert.equal(valid.structuredContent.sandbox, 'read_only');
  } finally {
    config.enableMcpAppUi = prevUi;
    config.allowFullAccess = prevFull;
    config.networkAccess = prevNet;
    config.allowNetworkAccess = prevAllowNet;
  }
});

test('ENABLE_MCP_APP_UI=true restores App UI tools and app-only metadata', () => {
  const prevUi = config.enableMcpAppUi;
  config.enableMcpAppUi = true;
  try {
    const server = createMcpServer({
      taskManager: dummyTaskManager(),
      tenant: 'unified-perm-test-on',
      mcpSession: 'sess-on-1',
    });
    const tools = server._registeredTools;
    assert.ok(tools.permission_open);
    assert.ok(tools.task_dashboard_open);
    assert.ok(tools.ui_probe);
    assert.deepEqual(tools.permission_get._meta?.ui?.visibility, ['app']);
    assert.deepEqual(tools.permission_set._meta?.ui?.visibility, ['app']);
  } finally {
    config.enableMcpAppUi = prevUi;
  }
});

test('formatApprovalPrompt renders plain-text prompts without fenced code blocks for awaiting_approval and permission rejections', () => {
  const pending = formatApprovalPrompt({
    task_id: 'task_abc123',
    version: 2,
    status: 'awaiting_approval',
    sandbox: 'full_access',
    network: true,
    cwd: '/tmp/work',
    approval: { reason: 'Requires explicit approval' },
  }, { command: 'systemctl status nginx' });
  assert.ok(pending);
  assert.doesNotMatch(pending, /```/);
  assert.match(pending, /task_id: task_abc123/);
  assert.match(pending, /expected_version: 2/);
  assert.match(pending, /confirm_high_risk=true/);
  assert.match(pending, /- Approve once/);
  assert.match(pending, /- Deny/);

  const rejected = formatApprovalPrompt({
    status: 'rejected',
    error: { code: 'session_permission_limit', message: 'This tenant is limited to workspace_write.' },
  }, { command: 'docker ps', sandbox: 'full_access' });
  assert.ok(rejected);
  assert.doesNotMatch(rejected, /```/);
  assert.match(rejected, /session_permission_limit/);
  assert.match(rejected, /permission_get/);
  assert.match(rejected, /permission_set/);
  assert.match(rejected, /1\. mode: plan \| build/);
  assert.match(rejected, /2\. sandbox: read_only \| workspace_write \| full_access/);
  assert.match(rejected, /3\. network: true \| false/);
  assert.match(rejected, /4\. alwaysAllow: true \| false/);

  assert.match(SERVER_INSTRUCTIONS, /Unified Permission Prompt Protocol/);
  assert.match(SERVER_INSTRUCTIONS, /DO NOT output a fenced plaintext code block/);
  assert.match(SERVER_INSTRUCTIONS, /EXACTLY these 4 fixed fields/);
  assert.match(SERVER_INSTRUCTIONS, /alwaysAllow: true \| false/);

  assert.equal(formatApprovalPrompt({ status: 'completed', stdout: 'ok' }), null);
});
