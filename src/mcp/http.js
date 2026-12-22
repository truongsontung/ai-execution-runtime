import express from 'express';
import { randomUUID, createHash } from 'node:crypto';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest, SUPPORTED_PROTOCOL_VERSIONS } from '@modelcontextprotocol/sdk/types.js';
import { config } from '../config.js';
import { logInfo, logError } from '../logger.js';
import { createMcpServer } from './server.js';
import { mountUi } from './ui.js';
import { unregisterMcpSession } from './sessionRegistry.js';
import { isAuthorizedBearer, resolveBearerBinding } from './auth.js';

function resolveTenant(req, oauthService) {
  const oauth = oauthService?.validateAccessToken(/^Bearer\s+(.+)$/i.exec(req.headers.authorization || '')?.[1] || '');
  if (oauth?.tenant) return oauth.tenant;
  const binding = resolveBearerBinding(req.headers.authorization || '', config);
  const boundTenant = typeof binding === 'string' ? binding : binding?.tenant;
  return boundTenant && config.tenantAllowlist.includes(boundTenant)
    ? boundTenant
    : config.defaultTenant;
}

function resolveCreatedBy(req, oauthService) {
  const oauth = oauthService?.validateAccessToken(/^Bearer\s+(.+)$/i.exec(req.headers.authorization || '')?.[1] || '');
  if (oauth?.principal) return oauth.principal;
  const binding = resolveBearerBinding(req.headers.authorization || '', config);
  const principal = typeof binding === 'object' && binding
    ? (binding.user_id ?? binding.principal_id ?? null)
    : null;
  return typeof principal === 'string' && principal.trim() ? principal : null;
}

// Safe fingerprint of the presented bearer (length + truncated hash only,
// never the credential) so auth rejections are diagnosable from logs alone:
// distinguishes "no header arrived" from "a different token arrived".
function bearerFingerprint(header) {
  if (!header) return 'absent';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  const credential = (match ? match[1] : header).trim();
  const hash = createHash('sha256').update(credential).digest('hex').slice(0, 12);
  if (match) return `bearer len=${credential.length} sha256_12=${hash}`;
  // Non-Bearer Authorization: log only the scheme word (text before the first
  // space, when present) plus length/hash — never the credential itself.
  const space = credential.indexOf(' ');
  const scheme = space > 0 ? credential.slice(0, space) : 'none';
  return `non-bearer scheme=${scheme} len=${credential.length} sha256_12=${hash}`;
}

function requireBearer(req, res, next, oauthService) {
  const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '');
  if (isAuthorizedBearer(req.headers.authorization || '', config) || oauthService?.validateAccessToken(bearer?.[1]?.trim() || '')) return next();
  logError(
    `MCP auth rejected path=${req.path} method=${req.method} bearer=${bearerFingerprint(req.headers.authorization)} session=${req.headers['mcp-session-id'] || '-'}`
  );
  const issuer = String(config.oauthIssuerUrl || '').replace(/\/$/, '');
  const metadataUrl = issuer ? `${issuer}/.well-known/oauth-protected-resource/mcp` : '';
  res.set('WWW-Authenticate', `Bearer realm="ai-execution-runtime", resource_metadata="${metadataUrl}", scope="mcp"`);
  res.status(401).json({
    jsonrpc: '2.0',
    error: { code: -32001, message: 'Unauthorized: missing or invalid bearer token' },
  });
}

export function createHttpApp({ taskManager, oauthService }) {
  const app = express();
  app.use(express.json({ limit: '10mb' })); // tunnel envelope limit is 10 MiB
  app.use(express.urlencoded({ extended: false, limit: '16kb' }));

  // One transport + one MCP server per MCP session (stateful mode).
  const transports = new Map();

  // OAuth discovery, dynamic client registration, authorization-code and token endpoints.
  oauthService?.mount(app);

  // Per-request method log: lets us see exactly which step a host (ChatGPT)
  // performs — initialize, tools/list, resources/list, resources/read, tools/call.
  // The URI/tool name matters: a cached tool meta can point at a retired URI.
  const describeBody = (body) => {
    const items = Array.isArray(body) ? body : body ? [body] : [];
    return items
      .filter((b) => typeof b?.method === 'string')
      .map((b) => {
        const p = b.params || {};
        if (b.method === 'resources/read') return `resources/read(${p.uri})`;
        if (b.method === 'tools/call') return `tools/call(${p.name})`;
        if (b.method === 'resources/list' || b.method === 'tools/list') return b.method;
        return b.method;
      });
  };

  const dispatch = async (req, res, body) => {
    // Newer clients (ChatGPT via the OpenAI tunnel, protocol 2026-07-28)
    // send an MCP-Protocol-Version this SDK does not support (latest:
    // 2025-11-25); the SDK transport rejects those requests with 400
    // before routing. Clamp unknown versions to the latest supported
    // one — method semantics handled here are unchanged across versions.
    // Also ensure Accept can receive both JSON and SSE responses.
    // The SDK's Node adapter (@hono/node-server) materializes web-standard
    // headers from req.rawHeaders, so rewrites must update rawHeaders too,
    // not just req.headers.
    const rewriteRawHeader = (name, value) => {
      const raw = req.rawHeaders;
      if (!Array.isArray(raw)) return;
      for (let i = 0; i + 1 < raw.length; i += 2) {
        if (String(raw[i]).toLowerCase() === name) {
          raw[i + 1] = value;
          return;
        }
      }
      raw.push(name, value);
    };
    const protoVer = req.headers['mcp-protocol-version'];
    if (protoVer && !SUPPORTED_PROTOCOL_VERSIONS.includes(protoVer)) {
      req.headers['mcp-protocol-version'] = SUPPORTED_PROTOCOL_VERSIONS[0];
      rewriteRawHeader('mcp-protocol-version', SUPPORTED_PROTOCOL_VERSIONS[0]);
    }
    // Same clamp for the version inside an `initialize` body: newer clients
    // send params.protocolVersion 2026-07-28, which this SDK rejects.
    for (const item of Array.isArray(body) ? body : body ? [body] : []) {
      const params = item?.params;
      if (
        item?.method === 'initialize' &&
        params &&
        typeof params.protocolVersion === 'string' &&
        !SUPPORTED_PROTOCOL_VERSIONS.includes(params.protocolVersion)
      ) {
        params.protocolVersion = SUPPORTED_PROTOCOL_VERSIONS[0];
      }
    }
    const accept = req.headers.accept || '';
    if (!accept.includes('application/json') || !accept.includes('text/event-stream')) {
      req.headers.accept = 'application/json, text/event-stream';
      rewriteRawHeader('accept', 'application/json, text/event-stream');
    }
    const sessionId = req.headers['mcp-session-id'];
    const methods = describeBody(body);
    const started = Date.now();
    res.on('finish', () => {
      if (methods.length) {
        logInfo(
          `MCP ${methods.join(',')} session=${sessionId || '-'} status=${res.statusCode} ms=${Date.now() - started}`
        );
      }
    });
    try {
      // No custom `server/discover` handling (pre-rename behavior): the
      // request falls through to the 400 "no valid MCP session" below, and
      // ChatGPT's connector setup falls back to the legacy initialize-first
      // flow. Answering discover with 200 made ChatGPT either pick the
      // stateless flow (widgets never mount: no initialize/session) or, when
      // 2026-07-28 was not advertised, abort connector creation entirely.
      if (sessionId && transports.has(sessionId)) {
        await transports.get(sessionId).handleRequest(req, res, body);
        return;
      }
      if (!sessionId && body && isInitializeRequest(body)) {
        const tenant = resolveTenant(req, oauthService);
        const mcpSession = randomUUID();
        const createdBy = resolveCreatedBy(req, oauthService);
        const server = createMcpServer({ taskManager, tenant, mcpSession, createdBy });
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => mcpSession,
          onsessioninitialized: (id) => {
            transports.set(id, transport);
            logInfo(`MCP session initialized: ${id} (tenant=${tenant})`);
          },
        });
        transport.onclose = () => {
          transports.delete(transport.sessionId);
          unregisterMcpSession(mcpSession);
          server.close().catch(() => {});
          logInfo(`MCP session closed: ${transport.sessionId}`);
        };
        await server.connect(transport);
        await transport.handleRequest(req, res, body);
        return;
      }
      // Stateless fallback for clients that negotiated protocol 2026-07-28
      // (ChatGPT caches that negotiation per connector): answer one-shot
      // read/call methods with an ephemeral server+transport in JSON mode
      // instead of the 400 below. Without this branch, stateless tool calls
      // fail hard (tunnel surfaces them as UNAVAILABLE) and the client does
      // not retry with `initialize`. Stateful sessions are untouched.
      const statelessItems = Array.isArray(body) ? body : body ? [body] : [];
      const statelessReadMethods = new Set([
        'tools/list',
        'resources/list',
        'resources/templates/list',
        'resources/read',
        'prompts/list',
        'ping',
        'tools/call',
      ]);
      if (
        (!sessionId || !transports.has(sessionId)) &&
        statelessItems.length > 0 &&
        statelessItems.every((b) => typeof b?.method === 'string' && statelessReadMethods.has(b.method))
      ) {
        const ephServer = createMcpServer({
          taskManager,
          tenant: resolveTenant(req, oauthService),
          mcpSession: randomUUID(),
          createdBy: resolveCreatedBy(req, oauthService),
        });
        const ephTransport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
          enableJsonResponse: true,
        });
        await ephServer.connect(ephTransport);
        try {
          await ephTransport.handleRequest(req, res, body);
        } finally {
          const closeEphemeral = () => {
            ephServer.close().catch(() => {});
            ephTransport.close().catch(() => {});
          };
          if (res.writableEnded) closeEphemeral();
          else res.on('finish', closeEphemeral);
        }
        return;
      }
      res.status(400).json({
        jsonrpc: '2.0',
        error: {
          code: -32000,
          message: 'Bad Request: no valid MCP session (send initialize first)',
        },
      });
    } catch (err) {
      logError('MCP request handling failed:', err);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message: `Internal server error: ${err.message}` },
        });
      }
    }
  };

  const auth = (req, res, next) => requireBearer(req, res, next, oauthService);
  app.post('/mcp', auth, (req, res) => dispatch(req, res, req.body));
  app.get('/mcp', auth, (req, res) => dispatch(req, res, undefined));
  app.delete('/mcp', auth, (req, res) => dispatch(req, res, undefined));

  // Anything else under /mcp is method-not-allowed per Streamable HTTP.
  app.all('/mcp', auth, (req, res) => {
    res.set('Allow', 'GET, POST, DELETE');
    res.status(405).json({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Method Not Allowed' },
    });
  });

  mountUi(app, taskManager);

  return app;
}
