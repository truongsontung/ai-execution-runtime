#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

fail() { echo "ERROR: $*" >&2; exit 1; }
command -v node >/dev/null 2>&1 || fail 'Node.js 20.12 or newer is required.'
command -v npm >/dev/null 2>&1 || fail 'npm is required.'
command -v openssl >/dev/null 2>&1 || fail 'openssl is required to generate a local MCP secret.'
command -v bwrap >/dev/null 2>&1 || fail 'bubblewrap (bwrap) is required by the Codex execution sandbox.'

node -e 'const [a,b]=process.versions.node.split(".").map(Number); if(a<20 || (a===20 && b<12)) process.exit(1)' \
  || fail "Node.js 20.12+ required; found $(node --version)."

CODEX_BIN="$(command -v codex || true)"
if [ -z "$CODEX_BIN" ] && [ -x "$HOME/.local/bin/codex" ]; then CODEX_BIN="$HOME/.local/bin/codex"; fi
[ -n "$CODEX_BIN" ] || fail 'Codex CLI not found on PATH. Install it and sign in with your own ChatGPT account first.'

DEFAULT_WORKSPACE="$HOME/ai-execution-work"
WORKSPACE_ROOT="${WORKSPACE_ROOT:-$DEFAULT_WORKSPACE}"
if [ -t 0 ]; then
  read -r -p "Workspace directory [$WORKSPACE_ROOT]: " INPUT_WORKSPACE
  WORKSPACE_ROOT="${INPUT_WORKSPACE:-$WORKSPACE_ROOT}"
fi
WORKSPACE_ROOT="$(mkdir -p "$WORKSPACE_ROOT" && cd "$WORKSPACE_ROOT" && pwd)"

if [ ! -f .env ]; then
  cp .env.example .env
  chmod 600 .env
fi

MCP_TOKEN="$(openssl rand -hex 32)"
INSTALL_CODEX_BIN="$CODEX_BIN" INSTALL_WORKSPACE_ROOT="$WORKSPACE_ROOT" INSTALL_MCP_TOKEN="$MCP_TOKEN" node --input-type=module <<'NODE'
import fs from 'node:fs';
const file = '.env';
let text = fs.readFileSync(file, 'utf8');
const values = {
  CODEX_BIN: process.env.INSTALL_CODEX_BIN,
  WORKSPACE_ROOT: process.env.INSTALL_WORKSPACE_ROOT,
  DEFAULT_WORKING_DIRECTORY: process.env.INSTALL_WORKSPACE_ROOT,
};
const auth = /^MCP_AUTH_TOKEN=(.*)$/m.exec(text)?.[1]?.trim();
if (!auth || auth.length < 32 || /^(CHANGE_ME|REPLACE_ME)/i.test(auth)) {
  values.MCP_AUTH_TOKEN = process.env.INSTALL_MCP_TOKEN;
}
for (const [key, value] of Object.entries(values)) {
  const line = `${key}=${value}`;
  const pattern = new RegExp(`^${key}=.*$`, 'm');
  if (pattern.test(text)) text = text.replace(pattern, line);
  else text += `${text.endsWith('\n') ? '' : '\n'}${line}\n`;
}
fs.writeFileSync(file, text, { mode: 0o600 });
fs.chmodSync(file, 0o600);
NODE

npm ci
npm test
node scripts/build-ui.mjs
node scripts/verify-ui-build.mjs

cat <<EOF

Installation checks passed.
  Repository : $ROOT
  Workspace  : $WORKSPACE_ROOT
  Codex CLI  : $CODEX_BIN
  MCP config : $ROOT/.env (permissions 600)

Next steps:
  1. Confirm your own Codex CLI sign-in: codex login status
  2. Start the runtime: npm start
  3. In another terminal, configure your own OpenAI Secure MCP Tunnel:
       export CONTROL_PLANE_API_KEY='your-own-runtime-key'
       export TUNNEL_ID='your-own-tunnel-id'
       scripts/setup-tunnel.sh
       scripts/run-tunnel.sh
  4. Add the tunnel's MCP endpoint to your own ChatGPT account.

This installer does not create a tunnel, use the maintainer's VPS, or provide
an OpenAI account or usage allowance.
EOF
