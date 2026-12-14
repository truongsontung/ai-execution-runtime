# Features

AI Execution Runtime exposes a controlled execution environment to an AI
assistant through MCP. Tool availability and behavior are defined by the
server's current tool catalog and configuration.

## MCP tool groups

| Tool | Purpose | Typical use |
| --- | --- | --- |
| `exec_command` | Start a shell command with a selected sandbox and timeout. | Run tests, inspect a host, install project dependencies. |
| `write_stdin` | Send input, resize a PTY, poll output or terminate an owned task. | Interact with a CLI or continue a long-running command. |
| `apply_patch` | Apply a structured patch through the Codex execution engine. | Create or update source files with a reviewable patch. |
| `task_list` | List tenant-visible tasks and their status. | Find active or recently completed work. |
| `task_get` | Inspect task metadata and current version. | Check ownership, execution policy and task state. |
| `task_output` | Read stdout/stderr from byte offsets. | Retrieve logs without rerunning a command. |
| `task_cancel` | Request cancellation of an owned task. | Stop a command that is no longer needed. |
| `permission_open` | Open the permission settings MCP App. | Review the tenant's execution mode and permissions. |
| `permission_approve` / `permission_deny` | Decide a specific pending approval request. | Explicitly allow or reject an elevated operation. |

## Permission model

- `read_only`: inspect without allowing workspace writes.
- `workspace_write`: write within configured writable roots.
- `full_access`: broad host access; high risk and disabled unless the server
  operator explicitly enables it.
- Network access is a separate permission and is disabled by default.
- The server's policy is authoritative. An MCP UI approval cannot override a
  server-side restriction.

## Dashboard

Compatible MCP hosts can render the embedded task and permission apps. The
standalone operator dashboard is served at `/ui` and should remain loopback-only
unless it is protected and intentionally exposed by the operator.

## Important boundaries

- The runtime is not a hosted IDE, model provider or quota provider.
- Codex CLI performs execution; the connected assistant performs reasoning.
- Host administration (for example `sudo`, systemd or Docker) requires a
  deliberate high-privilege configuration and approval path.
- Multi-process or multi-replica deployments need shared task storage and
  locking before task state can be safely coordinated across instances.
