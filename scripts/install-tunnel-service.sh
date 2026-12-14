#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PROFILE="${TUNNEL_PROFILE:-ai-execution-runtime}"
NODE_BIN="$(command -v node || true)"
[ -n "$NODE_BIN" ] || { echo 'node not found on PATH' >&2; exit 1; }
command -v systemctl >/dev/null 2>&1 || { echo 'systemctl not found; this helper requires systemd user services.' >&2; exit 1; }
command -v tunnel-client >/dev/null 2>&1 || { echo 'tunnel-client not found on PATH. Install it from the official OpenAI release first.' >&2; exit 1; }
[ -f "$ROOT/.env" ] || { echo 'Run scripts/install.sh first to create .env (scripts/run-tunnel.sh reads MCP_AUTH_TOKEN from it).' >&2; exit 1; }

PROFILE_FILE="$HOME/.config/tunnel-client/${PROFILE}.yaml"
[ -s "$PROFILE_FILE" ] || { echo "Tunnel profile not found: $PROFILE_FILE. Run scripts/setup-tunnel.sh first." >&2; exit 1; }

MCP_PORT="$("$NODE_BIN" --input-type=module -e 'import { loadEnvFile } from "node:process"; loadEnvFile(process.argv[1]); process.stdout.write(process.env.MCP_PORT || "3001")' "$ROOT/.env")"

UNIT_DIR="$HOME/.config/systemd/user"
UNIT_FILE="$UNIT_DIR/ai-execution-runtime-tunnel.service"
mkdir -p "$UNIT_DIR"
cat > "$UNIT_FILE" <<UNIT
[Unit]
Description=OpenAI Secure MCP Tunnel — AI Execution Runtime
After=network-online.target ai-execution-runtime.service
Wants=network-online.target
Requires=ai-execution-runtime.service
PartOf=ai-execution-runtime.service

[Service]
Type=simple
WorkingDirectory=$ROOT
Environment=HOME=$HOME
Environment=PATH=$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin
ExecStartPre=/bin/bash -lc 'for i in {1..60}; do if (echo > /dev/tcp/127.0.0.1/$MCP_PORT) >/dev/null 2>&1; then exit 0; fi; sleep 1; done; echo "MCP port $MCP_PORT did not become ready within 60 seconds" >&2; exit 1'
ExecStart=$ROOT/scripts/run-tunnel.sh
Restart=on-failure
RestartSec=5
UMask=0077

[Install]
WantedBy=default.target
UNIT
chmod 600 "$UNIT_FILE"
systemctl --user daemon-reload
systemctl --user enable --now ai-execution-runtime-tunnel.service
systemctl --user --no-pager --full status ai-execution-runtime-tunnel.service
printf '\nInstalled user service: %s\n' "$UNIT_FILE"
printf 'Note: PartOf makes this tunnel follow ai-execution-runtime.service restarts. If your profile expects CONTROL_PLANE_API_KEY from the environment instead of a stored key/env:/file: reference, add an EnvironmentFile drop-in for this service.\n'
