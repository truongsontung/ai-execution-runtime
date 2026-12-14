import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { config } from '../src/config.js';
import { registerMcpSession } from '../src/mcp/sessionRegistry.js';
import { applyPatch } from '../src/tools/applyPatch.js';
import { execCommand } from '../src/tools/execCommand.js';
import { resolveSandbox } from '../src/tools/sandbox.js';
import { writeStdin } from '../src/tools/writeStdin.js';
import { taskCancel } from '../src/tools/taskTools.js';
import { TaskManager } from '../src/tasks/taskManager.js';

function task(overrides = {}) {
  return {
    task_id: 'task_test', status: 'running', exit_code: null, duration_ms: 0,
    stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), truncated: false,
    output_limit: { cap_bytes: 1024, stdout_bytes: 0, stderr_bytes: 0 },
    cwd: config.workspaceRoot, sandbox: 'workspace_write', sandboxEffective: 'workspace_write',
    network: false, owner_session_id: 'tenant:regression', mcpSession: 'old-session',
    stdinEnabled: true, tty: false, version: 1, read_cursors: new Map(),
    ...overrides,
  };
}

test('apply_patch passes the tenant permission profile into its unlocked handler', async () => {
  const tenant = 'regression-apply';
  registerMcpSession({ tenant, mcpSession: 'session-a', createdBy: null }, { sandbox: 'workspace_write', network: false });
  const cwd = await mkdtemp(path.join(config.workspaceRoot, '.runtime-test-'));
  let created;
  const tm = {
    acquireFileLocks: () => ({ ok: true, paths: [] }),
    releaseFileLocks: () => {},
    createTask: (spec) => (created = task({ ...spec, task_id: 'task_patch', stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) })),
    runBuffered: async () => ({ stdout: 'Success. Updated the following files:\nA probe.txt\n', stderr: '', exitCode: 0 }),
  };
  try {
    const result = await applyPatch(tm, {
      cwd,
      patch: '*** Begin Patch\n*** Add File: probe.txt\n+hello\n*** End Patch',
    }, { tenant, mcpSession: 'session-a', controlIdentity: `tenant:${tenant}` });
    assert.equal(result.result.status, 'applied');
    assert.equal(created.owner_session_id, `tenant:${tenant}`);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test('network is off unless explicitly requested, and server policy blocks escalation', async () => {
  const off = resolveSandbox({ requested: 'workspace_write', network: false });
  assert.equal(off.ok, true);
  assert.equal(off.policy.networkAccess, false);
  const on = resolveSandbox({ requested: 'workspace_write', network: true });
  if (!config.networkAccess && !config.allowNetworkAccess) assert.equal(on.ok, false);
});

test('full_access does not falsely claim to isolate network=false', async () => {
  const tenant = 'regression-full-access-network';
  registerMcpSession({ tenant, mcpSession: 'session-a', createdBy: null }, { sandbox: 'full_access', network: true });
  const result = await execCommand({ createTask: () => assert.fail('must not create an unrestricted task') }, {
    command: 'true', network: false,
  }, { tenant, mcpSession: 'session-a', controlIdentity: `tenant:${tenant}` });
  assert.equal(result.result.error.code, 'network_isolation_unavailable_in_full_access');
});

test('exec_command records network=false even when the tenant preference allows network', async () => {
  const tenant = 'regression-network';
  registerMcpSession({ tenant, mcpSession: 'session-a', createdBy: null }, { sandbox: 'workspace_write', network: true });
  let created;
  const tm = {
    createTask: (spec) => (created = task({ ...spec, task_id: 'task_network', status: 'queued', stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) })),
    startTask: async (t) => { t.status = 'completed'; t.exit_code = 0; return { kind: 'completed' }; },
  };
  const result = await execCommand(tm, { command: 'true', network: false, yield_ms: 100 }, {
    tenant, mcpSession: 'session-a', controlIdentity: `tenant:${tenant}`,
  });
  assert.equal(result.result.status, 'completed');
  assert.equal(created.network, false);
  assert.equal(created.sandboxPolicy.networkAccess, false);
});

test('write_stdin allows a new MCP transport for the same authenticated tenant, not another tenant', async () => {
  const running = task();
  const tm = {
    get: () => running,
    client: { request: async () => ({}) },
    readNew: async () => ({ stdout: '', stderr: '', stdout_offset: 0, stderr_offset: 0, had_new_output: false }),
  };
  const allowed = await writeStdin(tm, { task_id: running.task_id, action: 'write', data: 'ok\n' }, {
    tenant: 'regression', mcpSession: 'new-transport-session', controlIdentity: 'tenant:regression',
  });
  assert.notEqual(allowed.result.error?.code, 'owner_control_required');
  const denied = await writeStdin(tm, { task_id: running.task_id, action: 'write', data: 'no\n' }, {
    tenant: 'regression', mcpSession: 'other-session', controlIdentity: 'tenant:other',
  });
  assert.equal(denied.result.error.code, 'owner_control_required');
});

test('task_cancel uses the stable tenant identity across MCP sessions', async () => {
  const running = task();
  const tm = {
    get: () => running,
    cancel: async (t) => { t.status = 'cancelled'; t.exit_code = 143; },
    readNew: async () => ({ stdout: '', stderr: '', stdout_offset: 0, stderr_offset: 0, had_new_output: false }),
    publicView: (t) => t,
  };
  const result = await taskCancel(tm, { task_id: running.task_id }, {
    tenant: 'regression', mcpSession: 'new-transport-session', controlIdentity: 'tenant:regression',
  });
  assert.equal(result.isError, false);
  assert.equal(running.status, 'cancelled');
});

test('approval decisions reject a different task owner', async () => {
  const pending = task({ status: 'awaiting_approval', approval: { decision: 'pending' }, owner_session_id: 'tenant:owner' });
  const result = await TaskManager.prototype.decideApproval.call({}, pending, {
    decision: 'approve', actorSession: 'tenant:other', expectedVersion: 1,
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'owner_control_required');
});
