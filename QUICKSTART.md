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

## Optional systemd user service

From the repository directory:

```bash
scripts/install-service.sh
systemctl --user status ai-execution-runtime
journalctl --user -u ai-execution-runtime -f
```

Remove only the service unit (not your repository, workspace or data):

```bash
scripts/uninstall-service.sh
```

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

## Important

Read [SECURITY.md](SECURITY.md), [ARCHITECTURE.md](ARCHITECTURE.md) and the
[FAQ](FAQ.md) before enabling broader permissions or connecting remotely.

- Do not set `ALLOW_INSECURE_LOCAL=true` for a tunnel.
- Do not expose port 3001 publicly.
- Keep full access and network escalation disabled unless required.
- Codex usage is subject to the allowance and limits of your own account.
