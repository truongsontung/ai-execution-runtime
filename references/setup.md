# Setup Guide — AI Execution Runtime (Self-Hosted)

All server source files are already included in this package (MIT license — see `LICENSE`). No external repository clone is required.

## Requirements

- Linux host (Ubuntu/Debian or equivalent)
- Node.js 20.12+ and npm
- `bubblewrap` (`bwrap`) with user namespaces enabled (`sudo apt-get install -y bubblewrap`)
- `openssl` for generating a local bearer token
- OpenAI Codex CLI installed and logged in on the host (`codex login`) — not bundled in this package

## 1. Install and start on your Linux machine or VPS

Unzip this package into a directory on your Linux host, then run:

```bash
scripts/install.sh
npm start
```

The MCP server listens on `127.0.0.1:3001` by default (loopback only). Copy `templates/.env.example` to `.env` (if `scripts/install.sh` has not already created it) and set a unique `MCP_AUTH_TOKEN` generated with:

```bash
openssl rand -hex 32
```

Optional: see `scripts/install-service.sh` and `scripts/uninstall-service.sh` to manage the server as a systemd user service.

## 2. Connect your AI client

- **Local MCP client (Bearer auth):** configure `http://127.0.0.1:3001/mcp` with header `Authorization: Bearer <your-token>` from `.env`. See `templates/mcp-config.example.json`.
- **Remote clients (ChatGPT, Gemini, Claude):** expose the loopback server over your own authenticated HTTPS tunnel and configure `OAUTH_ISSUER_URL` in `.env` for OAuth 2.1 (DCR + PKCE).
- **Unified permission mode:** keep `ENABLE_MCP_APP_UI=false` (default) so ChatGPT, Gemini, and Claude all use the standard `permission_get` / `permission_set` / `permission_approve` / `permission_deny` tools.

## 3. Security reminders

- Never expose port `3001` directly to the public internet without HTTPS and authentication.
- Never commit or share `.env`, bearer tokens, OAuth secrets, or private keys.
- Use `read_only` or `workspace_write` by default; approve `full_access` only for host-level administration.
