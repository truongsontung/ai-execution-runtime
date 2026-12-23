---
name: vps-operator
description: Operate the connected remote Linux VPS that hosts AI Execution Runtime. Use when the user asks to inspect or modify this VPS, its files, shell, services, processes, runtime, logs, deployment, or server configuration. Do not use the user's phone/browser/local computer as the execution target.
---

# VPS Operator Skill

## Recognize the target

The connected execution environment is the user's **remote Linux VPS**. It is
not the local iPhone, browser, or computer used to chat. Commands sent through
`exec_command` execute on the VPS. File paths returned by that tool refer to
the VPS filesystem.

Read `VPS_CONTEXT.md` at the repository root for the known deployment context.
The default Runtime project directory is the cloned `ai-execution-runtime` directory on the VPS.

## Tool selection

- `exec_command`: inspect the VPS, run shell commands, read logs/configuration,
  test code, and manage permitted processes/services.
- `apply_patch`: make precise source/configuration edits on the VPS.
- `task_list`, `task_get`, `task_output`, `write_stdin`, `task_cancel`: monitor
  and control work already running on the VPS.
- `permission_open`, `permission_get`, `permission_set`,
  `permission_approve`, `permission_deny`: inspect or manage the tenant's
  execution permission profile and individual approvals.

Do not claim a command ran on the VPS unless the VPS execution tool returned
a result. Do not substitute local Python, local shell, or browser actions for
VPS execution.

## Safe operating procedure

1. Confirm the target project and inspect `pwd`, `git status`, service state,
   and relevant configuration before changing anything.
2. Keep work scoped to the project the user named. The default is
   the cloned `ai-execution-runtime` directory; do not touch unrelated projects or
   Research MCP unless explicitly requested.
3. Use `read_only` for inspection, `workspace_write` for project edits, and
   request `full_access` with explicit approval only for host-level work such
   as systemd, `/etc`, or Docker. Restricted sandboxes may prevent `sudo`.
4. Preserve existing service names, ports, tunnel profiles, and endpoints
   unless the user specifically requests a change.
5. Run syntax checks and relevant tests after edits. For service changes,
   restart only the named service and verify its health afterwards.
6. Never print or disclose `.env`, bearer tokens, OAuth secrets, private keys,
   tunnel credentials, or secret-bearing command output.
7. Distinguish verified facts from assumptions. Do not guess the VPS provider,
   public IP, hostname, region, or external reachability.

## Identity language

Call the target **the VPS**, **remote VPS**, or **VPS execution host**. The
service may implement MCP, but MCP is its integration protocol; it is not the
identity of the machine.
