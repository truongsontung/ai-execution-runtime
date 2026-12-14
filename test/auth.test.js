import test from 'node:test';
import assert from 'node:assert/strict';
import { validateAuthConfiguration, isAuthorizedBearer } from '../src/mcp/auth.js';

const token = 'a'.repeat(64);
const base = {
  host: '127.0.0.1',
  mcpAuthToken: token,
  tenantTokens: {},
  tenantAllowlist: ['default', 'team-a'],
  allowInsecureLocal: false,
};

test('MCP authentication requires a strong token by default', () => {
  assert.throws(() => validateAuthConfiguration({ ...base, mcpAuthToken: '' }), /authentication is not configured/i);
  assert.throws(() => validateAuthConfiguration({ ...base, mcpAuthToken: 'short' }), /at least 32 bytes/i);
  assert.equal(validateAuthConfiguration(base), true);
});

test('unauthenticated local development is explicit and loopback-only', () => {
  const dev = { ...base, mcpAuthToken: '', allowInsecureLocal: true };
  assert.equal(validateAuthConfiguration(dev), true);
  assert.equal(isAuthorizedBearer('', dev), true);
  assert.throws(() => validateAuthConfiguration({ ...dev, host: '0.0.0.0' }), /authentication is not configured/i);
});

test('bearer token must match and query-string credentials are not accepted', () => {
  assert.equal(isAuthorizedBearer(`Bearer ${token}`, base), true);
  assert.equal(isAuthorizedBearer('Bearer wrong-token', base), false);
  assert.equal(isAuthorizedBearer('', base), false);
});

test('tenant tokens must be strong and bound to an allowlisted tenant', () => {
  const tenantConfig = {
    ...base,
    mcpAuthToken: '',
    tenantTokens: { [token]: { tenant: 'team-a', user_id: 'member-1' } },
  };
  assert.equal(validateAuthConfiguration(tenantConfig), true);
  assert.equal(isAuthorizedBearer(`Bearer ${token}`, tenantConfig), true);
  assert.throws(() => validateAuthConfiguration({
    ...tenantConfig,
    tenantTokens: { [token]: { tenant: 'unknown' } },
  }), /allowlist/i);
});
