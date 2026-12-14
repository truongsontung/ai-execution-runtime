# Security policy

AI Execution Runtime can execute commands and modify files on the machine where
it is installed. Treat it as a privileged local service, not as a harmless chat
integration.

## Supported deployment boundary

- Install each copy on the operator's own computer or VPS.
- Keep `MCP_HOST=127.0.0.1` when using an outbound secure MCP tunnel.
- Do not expose the MCP HTTP listener directly to the public internet.
- Use a unique bearer token with at least 32 random bytes. Generate one with
  `openssl rand -hex 32`; never reuse a token from another installation.
- Keep `.env`, tunnel credentials, Codex credentials and local profiles private.
- Do not enable `ALLOW_INSECURE_LOCAL` for a tunnel or any non-development use.

## Authentication

The runtime refuses to start if MCP authentication is not configured. Use
`MCP_AUTH_TOKEN` for a single personal installation or `MCP_TENANT_TOKENS` for
explicit token-to-tenant bindings. Caller-supplied tenant headers are not an
authorization mechanism. The query-string `access_token` form is not supported.

For the OpenAI Secure MCP Tunnel flow, `scripts/run-tunnel.sh` reads the local
MCP token from `.env` and sets `MCP_EXTRA_HEADERS=Authorization: env:MCP_AUTHORIZATION_HEADER`,
where `MCP_AUTHORIZATION_HEADER` holds the full `Bearer <token>` value
(tunnel-client expands `env:` references as the whole header value, so pointing
it at the raw token would send no `Bearer` scheme and be rejected).
The tunnel client resolves that reference and injects the header only when it
forwards a request to the configured local MCP origin; the static header is not
sent to the OpenAI tunnel control plane. Do not add a competing connector-side
Authorization header, because connector-forwarded headers override static MCP
headers. MCP request and response content still travels through the OpenAI
tunnel service. See the official [tunnel-client configuration](https://github.com/openai/tunnel-client/blob/master/docs/configuration.md)
and [architecture](https://github.com/openai/tunnel-client/blob/master/docs/architecture.md).

`ALLOW_INSECURE_LOCAL=true` is a development-only escape hatch and is accepted
only when `MCP_HOST` is loopback. It permits unauthenticated requests from local
processes and must never be enabled when a tunnel is connected.

## Execution permissions

- Start with `SANDBOX_DEFAULT=workspace_write` or `read_only`.
- Keep `ALLOW_FULL_ACCESS=false` and `ALLOW_NETWORK_ACCESS=false` unless there
  is a specific, understood need.
- Full access is broad host access. A UI approval is not a substitute for
  understanding the command being approved.
- A tunnel makes the MCP endpoint reachable by the configured remote client;
  protect the ChatGPT account, tunnel credential and MCP bearer token.
- The dashboard is loopback-only unless a separate `UI_TOKEN` is configured.

## Reporting a vulnerability

Do not open a public issue containing an exploitable vulnerability, credentials,
private logs or personal data. Use GitHub's private vulnerability reporting or
contact the repository maintainer privately with reproduction steps and impact.

## Scope

This project does not host user installations or operate a shared execution
server. Each operator is responsible for the security of their own host,
workspace, tunnel, credentials, network and OpenAI account.
