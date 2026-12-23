# Quick start

This project is self-hosted: install it on your own Linux computer or VPS. You
need your own Codex CLI installation and sign-in, plus whichever MCP client
and tunnel/domain you choose to connect. There is no shared server or account
supplied by this repository.

## Requirements

1. **Linux host** (Ubuntu/Debian/etc.; systemd optional). macOS is not
   currently a supported target for the `bubblewrap` execution sandbox.
2. **Node.js 20.12+ and npm**.
3. **`bubblewrap` (`bwrap`)** on `PATH`, with user namespaces enabled by the
   kernel/host policy (on Debian/Ubuntu: `sudo apt-get install -y bubblewrap`).
4. **`openssl`** for generating a local bearer token.
5. **OpenAI Codex CLI (external prerequisite — NOT bundled in this repo)**:
   - This repository does not include Codex CLI source code or binaries. It
     spawns your installed `codex app-server --stdio` process to reuse
     Codex's low-level execution sandbox (`bubblewrap`), PTY, timeouts, and
     `--codex-run-as-apply-patch` without calling Codex's agent/model loop.
   - Install Codex CLI using OpenAI's official installation method, make sure
     `codex` is on `PATH` (or at `~/.local/bin/codex`), and sign in with your
     own eligible ChatGPT account:

     ```bash
     codex --version
     codex login
     codex login status
     ```

### Note on Antigravity CLI (`agy`)

Antigravity CLI (`agy`) is **not** currently a drop-in replacement for the
`codex app-server` execution engine: its `acp` subcommand runs an Agent Client
Protocol session (invoking an agent/model loop) rather than exposing low-level
non-LLM `command/exec`, PTY resize/stdin, and `apply_patch` RPCs. You can,
however, use `agy` as an **MCP client** connected to this runtime (see
[Option A: Local MCP](#option-a-local-mcp-loopback) below).

## Install

```bash
git clone https://github.com/truongsontung/ai-execution-runtime.git
cd ai-execution-runtime
scripts/install.sh
```

The installer creates a private `.env`, generates a unique MCP bearer token,
records `CODEX_BIN`, sets a default workspace under your home directory,
installs dependencies (`npm ci`), and runs tests and UI build checks. It does
not configure a tunnel or connect to any maintainer infrastructure.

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

## Choose your connection mode

### Option A: Local MCP (loopback)

Use this when your MCP client runs on the same machine (or over an SSH port
forward). Keep `MCP_HOST=127.0.0.1` and authenticate with `MCP_AUTH_TOKEN`
from `.env`.

- **Endpoint:** `http://127.0.0.1:3001/mcp`
- **Header:** `Authorization: Bearer <MCP_AUTH_TOKEN>`
- **Dashboard (loopback-only by default):** `http://127.0.0.1:3001/ui`

Example with **Antigravity CLI (`agy`)**:

```bash
TOKEN="$(sed -n 's/^MCP_AUTH_TOKEN=//p' .env)"
agy mcp add --header "Authorization: Bearer $TOKEN" vps http://127.0.0.1:3001/mcp
agy mcp list
```

For any other local Streamable HTTP MCP client, point it at
`http://127.0.0.1:3001/mcp` with header `Authorization: Bearer <MCP_AUTH_TOKEN>`.

### Option B: Cloud / Remote MCP via OpenAI Secure MCP Tunnel (ChatGPT)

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
credentials: `CONTROL_PLANE_API_KEY` authenticates your `tunnel-client` to the
OpenAI tunnel control plane; `MCP_AUTH_TOKEN` protects your local MCP server.
`scripts/run-tunnel.sh` loads the latter from `.env` and configures
`tunnel-client` to inject it as a static `Authorization` header on the final
local hop. In ChatGPT, select your **Tunnel**, keep **Authentication** set to
**None / No authentication**, and tick the acknowledgement so connector headers
do not override the static header. The ChatGPT account also needs the tunnel's
workspace access (Read + Use).

### Option C: Cloud / Remote MCP via Cloudflare Tunnel + OAuth 2.1 DCR & PKCE (Gemini, Claude & HTTPS clients)

For remote MCP clients such as **Gemini** and **Claude** that require a public
HTTPS endpoint with OAuth 2.1 (Dynamic Client Registration + PKCE), keep the
runtime bound to
`127.0.0.1:3001` and terminate TLS through Cloudflare Tunnel (`cloudflared`):

1. Set the public HTTPS origin in `.env` (no trailing slash):

   ```bash
   OAUTH_ISSUER_URL=https://mcp.example.com
   ```

   Restart the runtime (`npm start` or `systemctl --user restart ai-execution-runtime`).
   OAuth client/token state is stored in `<LOG_DIR>/oauth-store.json` (mode `0600`)
   or `OAUTH_STORE_PATH`.

2. Expose `http://127.0.0.1:3001` through your own `cloudflared` tunnel:

   - **Quick test (ephemeral URL):**
     ```bash
     cloudflared tunnel --url http://127.0.0.1:3001
     ```
     Note: update `OAUTH_ISSUER_URL` to match the generated `https://*.trycloudflare.com`
     URL and restart the runtime whenever it changes.
   - **Stable production URL:** create a named tunnel in Cloudflare Zero Trust
     (`cloudflared tunnel create <name>`), map a DNS hostname such as
     `mcp.example.com` to `http://127.0.0.1:3001`, set
     `OAUTH_ISSUER_URL=https://mcp.example.com`, and run it as a service.

3. Connect your MCP client to `https://mcp.example.com/mcp`. The server exposes
   standard OAuth 2.1 discovery metadata, DCR, authorization code + PKCE,
   refresh, and revocation endpoints.

#### How to get and approve the OAuth token

You do **not** need to call `/token` manually or create an OAuth client ID/secret
in advance when linking Gemini or Claude:

1. **Read your Runtime owner token (`MCP_AUTH_TOKEN`) on the server:**

   ```bash
   sed -n 's/^MCP_AUTH_TOKEN=//p' .env
   ```

   Keep this secret private — it authorizes new OAuth connections.

2. **Add the connector in Gemini or Claude:**
   - Server URL: `https://mcp.example.com/mcp`
   - Leave **Client ID** and **Client Secret** blank (the client calls
     `/register` via Dynamic Client Registration automatically).

3. **Approve the consent screen in your browser:**
   - The client redirects you to `https://mcp.example.com/authorize`.
   - Paste your `MCP_AUTH_TOKEN` into the consent form and approve.

4. **Token exchange happens automatically:**
   - Your client calls `/token` with the authorization code and PKCE verifier
     and receives a short-lived `access_token` plus a persisted `refresh_token`
     (stored hashed in `logs/oauth-store.json`, mode `0600`).
   - To disconnect or invalidate a token later, revoke it via `/revoke` or
     delete/rotate the entry in `logs/oauth-store.json` (and rotate
     `MCP_AUTH_TOKEN` in `.env` if the owner token was ever exposed).

> **Quick distinction:** Use `MCP_AUTH_TOKEN` directly as `Authorization: Bearer <token>`
> only for **local/static Bearer** clients (Option A) or `tunnel-client` (Option B).
> For **OAuth 2.1** clients (Option C), `MCP_AUTH_TOKEN` is entered once on the
> `/authorize` consent page; the client manages its own access and refresh tokens.

### Restarts and MCP sessions

MCP sessions are stateful and held in memory. Restarting the runtime ends
every open session by design; an existing ChatGPT chat may then report
`Session terminated`. That is expected, not a connector misconfiguration:
confirm both services are `active` and port `3001` is listening, then
reconnect or start a new chat so the client creates a fresh session.
(A `server/discover … status=400` line in the journal while ChatGPT connects
is also expected — the client falls back to `initialize`.)

## Troubleshooting

- **`Codex CLI ... not found`:** Install Codex CLI, confirm
  `command -v codex` (or `~/.local/bin/codex`), and run `codex login`.
- **`bubblewrap (bwrap)` missing or permission denied:** Install `bubblewrap`
  and verify unprivileged user namespaces are enabled on your Linux host.
- **`401 Unauthorized` on `/mcp`:** Confirm the client sends
  `Authorization: Bearer <MCP_AUTH_TOKEN>` (for local/static Bearer mode) or
  completed OAuth 2.1 login (for `OAUTH_ISSUER_URL` mode).
- **`Session terminated` after restart:** Expected — reconnect or open a new
  session in your MCP client.

## Important

Read [SECURITY.md](SECURITY.md), [ARCHITECTURE.md](ARCHITECTURE.md) and the
[FAQ](FAQ.md) before enabling broader permissions or connecting remotely.

- Do not set `ALLOW_INSECURE_LOCAL=true` for a tunnel.
- Do not expose port 3001 publicly without a reverse proxy/tunnel and auth.
- Keep full access and network escalation disabled unless required.
- Codex usage is subject to the allowance and limits of your own account.
