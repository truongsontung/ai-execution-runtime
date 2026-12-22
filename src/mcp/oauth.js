import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rename, writeFile, chmod } from 'node:fs/promises';
import path from 'node:path';
import express from 'express';
const expressUrlencoded = express.urlencoded({ extended: false, limit: '16kb' });

const ACCESS_TTL_SECONDS = 15 * 60;
const CODE_TTL_SECONDS = 5 * 60;
const REFRESH_TTL_SECONDS = 30 * 24 * 60 * 60;
const ALLOWED_SCOPE = 'mcp';

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const pkceChallenge = (value) => createHash('sha256').update(value).digest('base64url');
const randomSecret = (bytes = 32) => randomBytes(bytes).toString('base64url');
const safeEqual = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};
const html = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

function formError(res, status, error, description) {
  return res.status(status).json({ error, error_description: description });
}

export function createOAuthService(config) {
  const issuer = String(config.oauthIssuerUrl || '').replace(/\/$/, '');
  const resource = `${issuer}/mcp`;
  const storePath = config.oauthStorePath;
  const store = { clients: {}, codes: {}, accessTokens: {}, refreshTokens: {} };
  let saveQueue = Promise.resolve();
  const registrationAttempts = new Map();

  async function load() {
    await mkdir(path.dirname(storePath), { recursive: true, mode: 0o700 });
    try {
      const parsed = JSON.parse(await readFile(storePath, 'utf8'));
      for (const key of Object.keys(store)) {
        if (parsed[key] && typeof parsed[key] === 'object') store[key] = parsed[key];
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    await save();
  }

  function save() {
    saveQueue = saveQueue.then(async () => {
      const snapshot = JSON.stringify(store, null, 2);
      const temp = `${storePath}.${process.pid}.tmp`;
      await writeFile(temp, snapshot, { mode: 0o600 });
      await chmod(temp, 0o600);
      await rename(temp, storePath);
      await chmod(storePath, 0o600);
    });
    return saveQueue;
  }

  function metadata() {
    return {
      issuer,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: `${issuer}/token`,
      revocation_endpoint: `${issuer}/revoke`,
      registration_endpoint: `${issuer}/register`,
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic', 'none'],
      scopes_supported: [ALLOWED_SCOPE],
    };
  }

  function protectedResourceMetadata() {
    return {
      resource,
      authorization_servers: [issuer],
      bearer_methods_supported: ['header'],
      scopes_supported: [ALLOWED_SCOPE],
      resource_name: 'VPS',
    };
  }

  function validateRedirectUri(uri) {
    try {
      const parsed = new URL(uri);
      return (parsed.protocol === 'https:' || parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') &&
        !parsed.username && !parsed.password && !parsed.hash;
    } catch {
      return false;
    }
  }

  function findClient(clientId) {
    return typeof clientId === 'string' ? store.clients[clientId] || null : null;
  }

  function verifyClient(req, body) {
    let clientId = body.client_id;
    let secret = body.client_secret;
    const basic = /^Basic\s+(.+)$/i.exec(req.headers.authorization || '');
    if (basic) {
      let decoded;
      try { decoded = Buffer.from(basic[1], 'base64').toString('utf8'); } catch { return null; }
      const split = decoded.indexOf(':');
      if (split < 0) return null;
      clientId = decodeURIComponent(decoded.slice(0, split));
      secret = decodeURIComponent(decoded.slice(split + 1));
    }
    const client = findClient(clientId);
    if (!client) return null;
    if (client.token_endpoint_auth_method === 'none') {
      return secret ? null : client;
    }
    return safeEqual(sha256(secret || ''), client.client_secret_hash) ? client : null;
  }

  function validResource(value) {
    return value === resource;
  }

  function prune() {
    const now = Date.now();
    for (const collection of ['codes', 'accessTokens', 'refreshTokens']) {
      for (const [key, item] of Object.entries(store[collection])) {
        if (!item || item.expires_at <= now || item.revoked) delete store[collection][key];
      }
    }
  }

  function mount(app) {
    if (!issuer || !/^https:\/\//i.test(issuer)) {
      throw new Error('OAUTH_ISSUER_URL must be configured as the public HTTPS origin before OAuth is enabled.');
    }

    const resourceDoc = protectedResourceMetadata();
    const authDoc = metadata();
    app.get('/.well-known/oauth-protected-resource', (_req, res) => res.json(resourceDoc));
    app.get('/.well-known/oauth-protected-resource/mcp', (_req, res) => res.json(resourceDoc));
    app.get('/.well-known/oauth-authorization-server', (_req, res) => res.json(authDoc));

    app.post('/register', async (req, res) => {
      const ip = String(req.ip || req.socket?.remoteAddress || 'unknown');
      const now = Date.now();
      const attempts = (registrationAttempts.get(ip) || []).filter((time) => now - time < 60 * 60 * 1000);
      if (attempts.length >= 20) return formError(res, 429, 'rate_limited', 'Too many client registrations from this address. Try again later.');
      attempts.push(now);
      registrationAttempts.set(ip, attempts);
      const input = req.body || {};
      const redirects = input.redirect_uris;
      if (!Array.isArray(redirects) || redirects.length < 1 || redirects.length > 10 ||
          redirects.some((uri) => typeof uri !== 'string' || !validateRedirectUri(uri))) {
        return formError(res, 400, 'invalid_client_metadata', 'redirect_uris must contain 1-10 HTTPS or localhost redirect URIs.');
      }
      const authMethod = input.token_endpoint_auth_method || 'client_secret_basic';
      if (!['client_secret_post', 'client_secret_basic', 'none'].includes(authMethod)) {
        return formError(res, 400, 'invalid_client_metadata', 'Unsupported token_endpoint_auth_method.');
      }
      const grants = input.grant_types || ['authorization_code', 'refresh_token'];
      const responses = input.response_types || ['code'];
      if (!Array.isArray(grants) || !grants.includes('authorization_code') ||
          !Array.isArray(responses) || !responses.includes('code')) {
        return formError(res, 400, 'invalid_client_metadata', 'Only authorization_code and refresh_token grants with response_type=code are supported.');
      }
      const clientId = `air_${randomSecret(18)}`;
      const clientSecret = authMethod === 'none' ? null : randomSecret(32);
      store.clients[clientId] = {
        client_id: clientId,
        client_name: typeof input.client_name === 'string' ? input.client_name.slice(0, 120) : 'MCP Client',
        redirect_uris: [...new Set(redirects)],
        token_endpoint_auth_method: authMethod,
        client_secret_hash: clientSecret ? sha256(clientSecret) : null,
        created_at: Date.now(),
      };
      await save();
      return res.status(201).json({
        client_id: clientId,
        ...(clientSecret ? { client_secret: clientSecret, client_secret_expires_at: 0 } : {}),
        client_id_issued_at: Math.floor(Date.now() / 1000),
        redirect_uris: store.clients[clientId].redirect_uris,
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: authMethod,
        client_name: store.clients[clientId].client_name,
      });
    });

    app.get('/authorize', (req, res) => {
      const { response_type, client_id, redirect_uri, state, code_challenge, code_challenge_method, resource: requestedResource } = req.query;
      const client = findClient(client_id);
      if (response_type !== 'code' || !client || !client.redirect_uris.includes(redirect_uri) ||
          typeof state !== 'string' || state.length < 1 || state.length > 2048 ||
          typeof code_challenge !== 'string' || code_challenge_method !== 'S256' ||
          !validResource(requestedResource)) {
        return res.status(400).type('text/plain').send('Invalid OAuth authorization request. Return to Gemini and retry connection.');
      }
      const fields = { client_id, redirect_uri, state, code_challenge, code_challenge_method, resource: requestedResource, scope: req.query.scope || ALLOWED_SCOPE };
      if (fields.scope.split(/\s+/).some((scope) => scope !== ALLOWED_SCOPE)) {
        return res.status(400).type('text/plain').send('Unsupported OAuth scope.');
      }
      const hidden = Object.entries(fields).map(([key, value]) => `<input type="hidden" name="${html(key)}" value="${html(value)}">`).join('');
      res.set('Cache-Control', 'no-store');
      return res.type('html').send(`<!doctype html><html lang="vi"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Authorize VPS</title><body style="font:16px system-ui;max-width:520px;margin:10vh auto;padding:24px;background:#111;color:#eee"><h2>Cho phép Gemini truy cập VPS?</h2><p>Ứng dụng: <b>${html(client.client_name)}</b></p><p>Quyền yêu cầu: thực thi các công cụ MCP theo quyền sandbox đã cấu hình.</p><form method="post" action="/authorize/consent">${hidden}<label for="owner_token">Mã quản trị VPS (MCP_AUTH_TOKEN)</label><input id="owner_token" name="owner_token" type="password" autocomplete="off" required style="display:block;box-sizing:border-box;width:100%;padding:14px;margin:12px 0;background:#222;color:#fff;border:1px solid #555;border-radius:8px"><button type="submit" style="padding:12px 20px;border:0;border-radius:8px">Đồng ý và kết nối</button></form><p style="color:#aaa;font-size:13px">Chỉ nhập mã quản trị khi địa chỉ trình duyệt là đúng tên miền máy chủ VPS.</p></body></html>`);
    });

    app.post('/authorize/consent', async (req, res) => {
      const { client_id, redirect_uri, state, code_challenge, code_challenge_method, resource: requestedResource, scope, owner_token } = req.body || {};
      const client = findClient(client_id);
      if (!config.mcpAuthToken || !safeEqual(owner_token || '', config.mcpAuthToken)) {
        return res.status(401).type('text/plain').send('Mã quản trị không đúng. Hãy quay lại Gemini và thử lại.');
      }
      if (!client || !client.redirect_uris.includes(redirect_uri) || !validResource(requestedResource) ||
          typeof state !== 'string' || typeof code_challenge !== 'string' || code_challenge_method !== 'S256' || scope !== ALLOWED_SCOPE) {
        return res.status(400).type('text/plain').send('Authorization request is no longer valid.');
      }
      const code = randomSecret(32);
      store.codes[sha256(code)] = {
        client_id, redirect_uri, code_challenge, resource: requestedResource, scope,
        expires_at: Date.now() + CODE_TTL_SECONDS * 1000,
      };
      await save();
      const target = new URL(redirect_uri);
      target.searchParams.set('code', code);
      target.searchParams.set('state', state);
      return res.redirect(302, target.toString());
    });

    app.post('/token', (req, res, next) => {
      if (req.is('application/x-www-form-urlencoded')) return expressUrlencoded(req, res, next);
      return next();
    }, async (req, res) => {
      prune();
      const body = req.body || {};
      const client = verifyClient(req, body);
      if (!client) return formError(res, 401, 'invalid_client', 'Client authentication failed.');
      if (body.grant_type === 'authorization_code') {
        const codeHash = sha256(body.code || '');
        const grant = store.codes[codeHash];
        if (!grant || grant.client_id !== client.client_id || grant.redirect_uri !== body.redirect_uri ||
            !validResource(body.resource) || grant.resource !== body.resource) {
          return formError(res, 400, 'invalid_grant', 'Authorization code is invalid, expired, or bound to another client/resource.');
        }
        const verifier = body.code_verifier || '';
        if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || pkceChallenge(verifier) !== grant.code_challenge) {
          return formError(res, 400, 'invalid_grant', 'PKCE verification failed.');
        }
        delete store.codes[codeHash];
        const accessToken = randomSecret(32);
        const refreshToken = randomSecret(48);
        const now = Date.now();
        store.accessTokens[sha256(accessToken)] = {
          client_id: client.client_id, resource: grant.resource, scope: grant.scope,
          expires_at: now + ACCESS_TTL_SECONDS * 1000,
        };
        store.refreshTokens[sha256(refreshToken)] = {
          client_id: client.client_id, resource: grant.resource, scope: grant.scope,
          expires_at: now + REFRESH_TTL_SECONDS * 1000,
        };
        await save();
        return res.set('Cache-Control', 'no-store').set('Pragma', 'no-cache').json({
          access_token: accessToken, token_type: 'Bearer', expires_in: ACCESS_TTL_SECONDS,
          refresh_token: refreshToken, scope: grant.scope,
        });
      }
      if (body.grant_type === 'refresh_token') {
        const refreshHash = sha256(body.refresh_token || '');
        const grant = store.refreshTokens[refreshHash];
        if (!grant || grant.client_id !== client.client_id || !validResource(body.resource) || grant.resource !== body.resource) {
          return formError(res, 400, 'invalid_grant', 'Refresh token is invalid, expired, or bound to another client/resource.');
        }
        const accessToken = randomSecret(32);
        const now = Date.now();
        store.accessTokens[sha256(accessToken)] = {
          client_id: client.client_id, resource: grant.resource, scope: grant.scope,
          expires_at: now + ACCESS_TTL_SECONDS * 1000,
        };
        // Gemini Connected Apps uses persistent linking: keep the same refresh
        // token and extend its server-side expiry instead of rotating it.
        grant.expires_at = now + REFRESH_TTL_SECONDS * 1000;
        await save();
        return res.set('Cache-Control', 'no-store').set('Pragma', 'no-cache').json({
          access_token: accessToken, token_type: 'Bearer', expires_in: ACCESS_TTL_SECONDS,
          refresh_token: body.refresh_token, scope: grant.scope,
        });
      }
      return formError(res, 400, 'unsupported_grant_type', 'Only authorization_code and refresh_token are supported.');
    });

    app.post('/revoke', async (req, res) => {
      const body = req.body || {};
      const client = verifyClient(req, body);
      if (!client) return formError(res, 401, 'invalid_client', 'Client authentication failed.');
      const tokenHash = sha256(body.token || '');
      const access = store.accessTokens[tokenHash];
      const refresh = store.refreshTokens[tokenHash];
      if (access?.client_id === client.client_id) delete store.accessTokens[tokenHash];
      if (refresh?.client_id === client.client_id) {
        delete store.refreshTokens[tokenHash];
        for (const [hash, grant] of Object.entries(store.accessTokens)) {
          if (grant.client_id === client.client_id) delete store.accessTokens[hash];
        }
        for (const [hash, grant] of Object.entries(store.refreshTokens)) {
          if (grant.client_id === client.client_id) delete store.refreshTokens[hash];
        }
      }
      await save();
      return res.status(200).end();
    });
  }

  function validateAccessToken(token) {
    if (typeof token !== 'string' || !token) return null;
    prune();
    const grant = store.accessTokens[sha256(token)];
    if (!grant || grant.resource !== resource || grant.expires_at <= Date.now()) return null;
    return { tenant: config.defaultTenant, principal: `oauth:${grant.client_id}`, client_id: grant.client_id };
  }

  return { load, mount, validateAccessToken, issuer, resource };
}
