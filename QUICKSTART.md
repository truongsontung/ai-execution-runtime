# Quick start

This project is self-hosted: install it on your own Linux computer or VPS. You
need your own ChatGPT account, Codex CLI sign-in, OpenAI tunnel and tunnel
credential. There is no shared server or account supplied by this repository.

## Requirements

- Linux with systemd optional; macOS is not currently a supported target for
  the bubblewrap-based execution sandbox.
- Node.js 20.12+ and npm.
- Codex CLI installed and signed in with your own eligible ChatGPT account.
- `bubblewrap` (`bwrap`) available on PATH and user namespaces permitted by the
  host's security policy.
- `openssl` for generating a local bearer token.

## Install

```bash
git clone https://github.com/truongsontung/ai-execution-runtime.git
cd ai-execution-runtime
scripts/install.sh
```

The installer creates a private `.env`, generates a unique MCP bearer token,
sets a default workspace under your home directory, installs dependencies and
runs the test/UI checks. It does not configure an OpenAI tunnel or connect to
any maintainer infrastructure.

Sign in to Codex CLI if you have not already:

```bash
codex login
codex login status
```

Start the runtime:

```bash
npm start
```

The MCP listener binds to `127.0.0.1:3001` by default. Keep it on loopback when
using a tunnel. The `.env` file is loaded automatically; shell/service
environment variables take precedence over values in `.env`.

## Optional systemd user services

From the repository directory, install the runtime service (it loads the
token from `.env` via `EnvironmentFile`):

```bash
scripts/install-service.sh
systemctl --user status ai-execution-runtime
journalctl --user -u ai-execution-runtime -f
```

Remove only the service unit (not your repository, workspace or data):

```bash
scripts/uninstall-service.sh
```

After the tunnel profile exists (next section), you can also run the tunnel
client under systemd. It starts after the runtime, waits for the MCP port,
follows runtime restarts (`PartOf=`), and launches `scripts/run-tunnel.sh`
(which derives the `Bearer` Authorization header from `.env`):

```bash
scripts/install-tunnel-service.sh
systemctl --user status ai-execution-runtime-tunnel
journalctl --user -u ai-execution-runtime-tunnel -f
```

Verify the local MCP endpoint before connecting ChatGPT — unauthenticated
requests must be rejected, and an `initialize` carrying the token from `.env`
must succeed:

```bash
TOKEN="$(sed -n 's/^MCP_AUTH_TOKEN=//p' .env)"
curl -s -o /dev/null -w '%{http_code}\n' -X POST http://127.0.0.1:3001/mcp \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"smoke-test","version":"0"}}}'
# expect: 401
curl -s -X POST http://127.0.0.1:3001/mcp \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"smoke-test","version":"0"}}}'
# expect: HTTP 200 with an mcp-session-id response header
```

### Restarts and MCP sessions

MCP sessions are stateful and held in memory. Restarting the runtime ends
every open session by design; an existing ChatGPT chat may then report
`Session terminated`. That is expected, not a connector misconfiguration:
confirm both services are `active` and port `3001` is listening, then
reconnect or start a new chat so the client creates a fresh session.
(A `server/discover … status=400` line in the journal while ChatGPT connects
is also expected — the client falls back to `initialize`.)

## Connect your own secure MCP tunnel

Create a tunnel and runtime credential under your own OpenAI account, then
install the official `tunnel-client` from its official release/documentation.
Do not download an unverified binary from an unofficial mirror.

```bash
export CONTROL_PLANE_API_KEY='your-own-runtime-key'
export TUNNEL_ID='your-own-tunnel-id'
scripts/setup-tunnel.sh
scripts/run-tunnel.sh
```

The tunnel forwards to `http://127.0.0.1:3001/mcp`. There are two separate
credentials: `CONTROL_PLANE_API_KEY` authenticates your tunnel-client to the
OpenAI tunnel control plane; `MCP_AUTH_TOKEN` protects your local MCP server.
`scripts/run-tunnel.sh` loads the latter from `.env` and configures
tunnel-client to inject it as a static `Authorization` header on the final
local hop. In ChatGPT, leave connector-side MCP authentication unset so it
does not override that header. Keep both credentials and `.env` private.

In the ChatGPT connector flow, select your **Tunnel**, keep **Authentication**
set to **None / No authentication**, and tick the acknowledgement. Do not put
either credential into the connector: the OpenAI runtime key belongs only to
`tunnel-client`, and the local MCP token is injected by `tunnel-client` on the
last hop. The ChatGPT account also needs the tunnel's workspace access
(Read + Use) or ChatGPT reports that the MCP server refused access.

## Important

Read [SECURITY.md](SECURITY.md), [ARCHITECTURE.md](ARCHITECTURE.md) and the
[FAQ](FAQ.md) before enabling broader permissions or connecting remotely.

- Do not set `ALLOW_INSECURE_LOCAL=true` for a tunnel.
- Do not expose port 3001 publicly.
- Keep full access and network escalation disabled unless required.
- Codex usage is subject to the allowance and limits of your own account.
