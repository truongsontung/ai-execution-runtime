---
name: ai-execution-runtime
description: Connect and safely operate a self-hosted Linux computer or VPS using AI Execution Runtime (MIT-licensed MCP server bundled in this package). Use when installing, configuring, inspecting, editing files, running sandboxed shell commands, or managing services on a user-owned Linux machine or VPS through ChatGPT, Gemini, Claude, Codex CLI, or Cursor.
---

# AI Execution Runtime — Self-Hosted Linux & VPS Operator

Operate a **user-owned remote Linux machine or VPS** using the bundled **AI Execution Runtime** MCP server (MIT license, 100% self-hosted — no third-party hosting or shared credentials).

## Quick setup

All source files needed to run the server on your own Linux machine or VPS are included in this package. Follow `references/setup.md` and use `templates/mcp-config.example.json` and `templates/.env.example` for configuration.

## Target recognition

- The connected execution environment is the user's **Linux computer or VPS** — never substitute the user's phone, browser, or local chat environment for VPS commands.
- Commands run via `exec_command` execute on the remote host inside the requested sandbox.

## Core tools

- `exec_command`: run shell commands, inspect logs/configs, run tests/builds, and manage permitted services.
- `apply_patch`: apply precise source/config edits using Codex's patch format (`*** Begin Patch` ... `*** End Patch`).
- `task_list`, `task_get`, `task_output`, `write_stdin`, `task_cancel`: monitor and control background/long-running tasks on the VPS.
- `permission_get`, `permission_set`, `permission_approve`, `permission_deny`: inspect or manage the tenant's execution permission profile and individual task approvals.

## Unified permission prompt protocol

1. Never escalate `mode`, `sandbox`, `network`, or `alwaysAllow` silently. Always obtain explicit user confirmation first.
2. When asking to change permissions (`permission_set`), present these exact 4 fields in order:
   - `mode`: `plan` | `build`
   - `sandbox`: `read_only` | `workspace_write` | `full_access`
   - `network`: `true` | `false`
   - `alwaysAllow`: `true` | `false`
3. When a task returns `status="awaiting_approval"`, ask the user to choose:
   - **Approve once** (call `permission_approve` with `task_id` and `expected_version`; include `confirm_high_risk: true` for `full_access`).
   - **Deny** (call `permission_deny` with `task_id` and `expected_version`).
4. Server policy (`ALLOW_FULL_ACCESS`, `ALLOW_NETWORK_ACCESS`, Plan Mode read-only rules) is strictly authoritative.

## Safe operating procedure

1. Inspect `pwd`, `git status`, service state, and relevant configuration before changing anything.
2. Use `read_only` for inspection, `workspace_write` for project edits, and request `full_access` with explicit approval only for host-level tasks such as `systemd`, `/etc`, or Docker.
3. Run syntax checks and relevant tests after edits; for service changes, restart only the named service and verify health afterwards.
4. Never print or disclose `.env`, bearer tokens, OAuth secrets, private keys, or tunnel credentials.
5. Never claim a command ran on the VPS unless `exec_command` returned a result.

## Attribution & License

AI Execution Runtime — created by Tung, released under the MIT License (see `LICENSE` included in this package).
