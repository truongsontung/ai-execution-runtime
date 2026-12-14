#!/usr/bin/env bash
# Run the tunnel-client for the AI Execution Runtime profile.
# Requires: CONTROL_PLANE_API_KEY in env (or already-stored key in the profile).
set -euo pipefail
PROFILE="${TUNNEL_PROFILE:-ai-execution-runtime}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# Load only the MCP bearer token from this installation's private .env.
# tunnel-client resolves env:MCP_AUTH_TOKEN locally and injects the header only
# on the final tunnel-client -> MCP-server hop.
if [ -z "${MCP_AUTH_TOKEN:-}" ] && [ -f "$ROOT/.env" ]; then
  MCP_AUTH_TOKEN="$(node --input-type=module -e 'import { loadEnvFile } from "node:process"; loadEnvFile(process.argv[1]); process.stdout.write(process.env.MCP_AUTH_TOKEN || "")' "$ROOT/.env")"
fi
if [ "${#MCP_AUTH_TOKEN}" -lt 32 ]; then
  echo "A strong MCP_AUTH_TOKEN was not found in $ROOT/.env." >&2
  echo "Run scripts/install.sh first, or set MCP_AUTH_TOKEN in the environment." >&2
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

if ! command -v tunnel-client >/dev/null 2>&1; then
  echo "tunnel-client is not installed or not on PATH." >&2
  exit 1
fi

CFG="$HOME/.config/tunnel-client/${PROFILE}.yaml"
if [ ! -s "$CFG" ]; then
  echo "Tunnel profile not found: $CFG" >&2
  echo "Run scripts/setup-tunnel.sh with your own TUNNEL_ID and credential first." >&2
  exit 1
fi

exec tunnel-client run --profile "$PROFILE"
