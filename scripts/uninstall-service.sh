#!/usr/bin/env bash
set -euo pipefail
command -v systemctl >/dev/null 2>&1 || { echo 'systemctl not found.' >&2; exit 1; }
systemctl --user disable --now ai-execution-runtime.service 2>/dev/null || true
UNIT_FILE="$HOME/.config/systemd/user/ai-execution-runtime.service"
rm -f "$UNIT_FILE"
systemctl --user daemon-reload
systemctl --user reset-failed ai-execution-runtime.service 2>/dev/null || true
echo 'User service removed. Repository, workspace, .env and task data were not deleted.'
