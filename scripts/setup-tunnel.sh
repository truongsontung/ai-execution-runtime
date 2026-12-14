#!/usr/bin/env bash
# Configure an already-installed openai/tunnel-client profile that forwards
# the AI Execution Runtime MCP endpoint through the OpenAI Secure MCP Tunnel.
set -euo pipefail

TUNNEL_ID="${TUNNEL_ID:-}"
PROFILE="${TUNNEL_PROFILE:-ai-execution-runtime}"
MCP_URL="${MCP_URL:-http://127.0.0.1:3001/mcp}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if [ -z "${MCP_AUTH_TOKEN:-}" ] && [ -f "$ROOT/.env" ]; then
  MCP_AUTH_TOKEN="$(node --input-type=module -e 'import { loadEnvFile } from "node:process"; loadEnvFile(process.argv[1]); process.stdout.write(process.env.MCP_AUTH_TOKEN || "")' "$ROOT/.env")"
fi
if [ "${#MCP_AUTH_TOKEN}" -lt 32 ]; then
  echo "A strong MCP_AUTH_TOKEN was not found in $ROOT/.env. Run scripts/install.sh first." >&2
  exit 1
fi
export MCP_AUTH_TOKEN
# tunnel-client expands env: references as the WHOLE header value, and the MCP
# server requires the Bearer scheme: "Authorization: env:MCP_AUTH_TOKEN" would
# send the raw token without "Bearer " and be rejected (401). Point the header
# at a variable holding the full "Bearer <token>" value instead.
MCP_AUTHORIZATION_HEADER="Bearer ${MCP_AUTH_TOKEN}"
export MCP_AUTHORIZATION_HEADER
export MCP_EXTRA_HEADERS="Authorization: env:MCP_AUTHORIZATION_HEADER"
export MCP_DISCOVERY_EXTRA_HEADERS="Authorization: env:MCP_AUTHORIZATION_HEADER"

if [ -z "$TUNNEL_ID" ]; then
  echo "TUNNEL_ID is required. Create your own tunnel and export its ID first." >&2
  echo "  export TUNNEL_ID='your-tunnel-id'" >&2
  exit 1
fi

if ! command -v tunnel-client >/dev/null 2>&1; then
  cat >&2 <<'MESSAGE'
tunnel-client is not installed.
Install it from the official OpenAI tunnel-client release/documentation,
verify the downloaded artifact, and ensure it is available on PATH:
  https://github.com/openai/tunnel-client/releases
MESSAGE
  exit 1
fi

if [ -z "${CONTROL_PLANE_API_KEY:-}" ]; then
  cat <<EOF

Missing CONTROL_PLANE_API_KEY (runtime API key from
Platform -> Settings -> Organization -> Tunnels).

  export CONTROL_PLANE_API_KEY="sk-..."
  $0

EOF
  exit 1
fi

echo "==> creating profile '$PROFILE'"
tunnel-client init \
  --profile "$PROFILE" \
  --tunnel-id "$TUNNEL_ID" \
  --mcp-server-url "$MCP_URL"

echo "==> validating"
tunnel-client doctor --profile "$PROFILE" --explain

cat <<EOF

Done. Start the runtime + tunnel:

  cd ~/ai-execution-runtime && npm start          # terminal 1
  tunnel-client run --profile $PROFILE          # terminal 2 (keeps polling)

EOF
