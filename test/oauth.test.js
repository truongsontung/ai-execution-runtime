import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createOAuthService } from '../src/mcp/oauth.js';

const sha256 = (value) => createHash('sha256').update(value).digest('base64url');

test('OAuth DCR, PKCE authorization code, audience binding, refresh persistence and revoke', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'air-oauth-'));
  const config = {
    oauthIssuerUrl: 'https://runtime.example.test',
    oauthStorePath: path.join(dir, 'oauth-store.json'),
    mcpAuthToken: 'owner-secret-for-test-only',
    defaultTenant: 'default',
  };
  const oauth = createOAuthService(config);
  await oauth.load();
  const app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  oauth.mount(app);
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const metadata = await fetch(`${base}/.well-known/oauth-authorization-server`).then((r) => r.json());
    assert.equal(metadata.registration_endpoint, 'https://runtime.example.test/register');
    assert.equal(metadata.revocation_endpoint, 'https://runtime.example.test/revoke');

    const redirectUri = 'https://oauth-redirect.googleusercontent.com/r/test-app';
    const registration = await fetch(`${base}/register`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Gemini test', redirect_uris: [redirectUri],
        grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
        token_endpoint_auth_method: 'client_secret_post',
      }),
    });
    assert.equal(registration.status, 201);
    const client = await registration.json();

    const verifier = randomBytes(32).toString('base64url');
    const state = 'state-123';
    const authParams = new URLSearchParams({
      response_type: 'code', client_id: client.client_id, redirect_uri: redirectUri,
      state, code_challenge: sha256(verifier), code_challenge_method: 'S256',
      resource: 'https://runtime.example.test/mcp', scope: 'mcp',
    });
    const authorize = await fetch(`${base}/authorize?${authParams}`, { redirect: 'manual' });
    assert.equal(authorize.status, 200);
    const consent = await fetch(`${base}/authorize/consent`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: client.client_id, redirect_uri: redirectUri, state,
        code_challenge: sha256(verifier), code_challenge_method: 'S256',
        resource: 'https://runtime.example.test/mcp', scope: 'mcp',
        owner_token: config.mcpAuthToken,
      }), redirect: 'manual',
    });
    assert.equal(consent.status, 302);
    const code = new URL(consent.headers.get('location')).searchParams.get('code');

    const tokenResponse = await fetch(`${base}/token`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code', client_id: client.client_id,
        client_secret: client.client_secret, code, redirect_uri: redirectUri,
        code_verifier: verifier, resource: 'https://runtime.example.test/mcp',
      }),
    });
    assert.equal(tokenResponse.status, 200);
    const tokens = await tokenResponse.json();
    assert.equal(oauth.validateAccessToken(tokens.access_token).tenant, 'default');
    assert.equal(oauth.validateAccessToken('not-a-token'), null);

    const refreshResponse = await fetch(`${base}/token`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token', client_id: client.client_id,
        client_secret: client.client_secret, refresh_token: tokens.refresh_token,
        resource: 'https://runtime.example.test/mcp',
      }),
    });
    assert.equal(refreshResponse.status, 200);
    const refreshed = await refreshResponse.json();
    assert.equal(refreshed.refresh_token, tokens.refresh_token, 'persistent linking retains refresh token');
    assert.ok(oauth.validateAccessToken(refreshed.access_token));

    const revoke = await fetch(`${base}/revoke`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: client.client_id, client_secret: client.client_secret, token: refreshed.access_token }),
    });
    assert.equal(revoke.status, 200);
    assert.equal(oauth.validateAccessToken(refreshed.access_token), null);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});
