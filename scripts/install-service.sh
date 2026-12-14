#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NODE_BIN="$(command -v node || true)"
[ -n "$NODE_BIN" ] || { echo 'node not found on PATH' >&2; exit 1; }
command -v systemctl >/dev/null 2>&1 || { echo 'systemctl not found; this helper requires systemd user services.' >&2; exit 1; }
[ -f "$ROOT/.env" ] || { echo 'Run scripts/install.sh first to create .env.' >&2; exit 1; }

UNIT_DIR="$HOME/.config/systemd/user"
UNIT_FILE="$UNIT_DIR/ai-execution-runtime.service"
mkdir -p "$UNIT_DIR"
cat > "$UNIT_FILE" <<UNIT
[Unit]
Description=AI Execution Runtime (personal MCP execution host)
After=default.target

[Service]
Type=simple
WorkingDirectory=$ROOT
EnvironmentFile=$ROOT/.env
Environment=PATH=$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=$NODE_BIN $ROOT/src/index.js
Restart=on-failure
RestartSec=5
UMask=0077

[Install]
WantedBy=default.target
UNIT
chmod 600 "$UNIT_FILE"
systemctl --user daemon-reload
systemctl --user enable --now ai-execution-runtime.service
systemctl --user --no-pager --full status ai-execution-runtime.service
printf '\nInstalled user service: %s\n' "$UNIT_FILE"
