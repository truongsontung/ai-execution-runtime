# AI Execution Runtime

[![CI](https://github.com/truongsontung/ai-execution-runtime/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/truongsontung/ai-execution-runtime/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Platform: Linux](https://img.shields.io/badge/platform-Linux-blue.svg)](#run)

**Give your AI a place to work — on your own computer or VPS.**

**Bring your own machine. Bring your own ChatGPT account. Keep control of your code and infrastructure.**

AI Execution Runtime is a self-hosted [Model Context Protocol (MCP)](https://modelcontextprotocol.io/)
server that each user installs and runs on **their own computer or their own
VPS**. It connects that user's ChatGPT account to that user's machine, giving
the assistant controlled tools to inspect local files, write and patch code,
run terminal commands, manage long-running tasks, inspect output, and operate
within permission and sandbox policies.

There is no shared execution server operated by this project. Each installation
has its own runtime process, workspace, Codex sign-in, tunnel configuration and
ChatGPT MCP connection. The project maintainer's VPS is not part of another
user's execution path.

The project uses **Codex CLI's app-server as its execution engine**. The runtime
does not run Codex's agent loop or perform model inference itself: the connected
AI assistant remains responsible for reasoning and deciding what work to do;
the runtime provides the remote execution environment.

When Codex CLI is authenticated with an eligible ChatGPT account, Codex usage
can be covered by the Codex allowance associated with that account, subject to
the current plan, usage limits and OpenAI policies. This is not unlimited usage
and is distinct from API-key billing. No separate OpenAI API key is required for
that ChatGPT-authenticated Codex sign-in flow.

**Core idea:** Your ChatGPT is the coordinator, your Codex CLI provides the
execution engine, and your own computer or VPS provides the files, tools and
computing environment.

> **Project status:** This repository is under active development. Review the
> security notes and deployment prerequisites before exposing an instance to
> any remote client. Use [QUICKSTART.md](QUICKSTART.md) for the clean-machine installer and
> [SECURITY.md](SECURITY.md) for deployment requirements. The installer targets
> Linux hosts with the Codex CLI and bubblewrap prerequisites.

```
YOUR ChatGPT account
       |
       | Your personal custom MCP connection
       v
YOUR OpenAI Secure MCP Tunnel  <── outbound HTTPS ──  YOUR tunnel-client
                                                       |
                                                       v
                                             YOUR computer / VPS
                                             AI Execution Runtime
                                             - MCP server + authentication
                                             - Task Manager + permission policy
                                                       |
                                                       | JSON-RPC over stdio
                                                       v
                                             YOUR Codex CLI app-server
                                             - bubblewrap sandbox
                                             - command / PTY execution
                                                       |
                                                       v
                                             YOUR files, tools, projects
```

## Why use it?

AI Execution Runtime is for developers and power users who want an AI assistant
to do real work on a machine they control—not just describe commands in a chat.
Connect your own ChatGPT account to your own Linux computer or VPS and let the
assistant work through a permission-controlled MCP interface.

**What makes it different**
- **Self-hosted by design:** every user installs and operates their own instance.
- **Your infrastructure stays yours:** source files, processes, credentials and
  compute remain on your computer or VPS.
- **No central execution service:** this project does not route your work through
  the maintainer's server.
- **You choose the access level:** read-only, workspace-write and explicitly
  gated full-access modes.
- **AI-client flexible:** MCP provides the integration boundary for compatible
  clients; Codex CLI app-server supplies the local execution engine.

If this project is useful, please **star the repository**, share it with other
developers, and open an issue for bugs or feature ideas. Contributions and
carefully scoped pull requests are welcome—see
[CONTRIBUTING.md](CONTRIBUTING.md).


Most AI chat interfaces can explain how to perform a task, but cannot directly
inspect or operate files and processes on a user's private machine. AI
Execution Runtime bridges that gap through MCP while keeping the execution
environment under that individual user's control. The user creates and owns
their own OpenAI tunnel and configures their own ChatGPT connection; no shared
tunnel, credential or VPS is supplied by the project.

Typical workflows include:

- Build, edit, refactor and debug Node.js, Python and other software projects.
- Run shell commands, tests, build tools and deployment scripts.
- Inspect logs, processes, disk usage and service status.
- Manage long-running commands and retrieve their output by task ID.
- Apply structured code patches and validate the result.
- Maintain Git repositories and automate repeatable development workflows.
- Connect compatible MCP clients through a supported secure tunnel.

What is possible depends on installed software, VPS resources, the configured
workspace and the permissions explicitly granted to the runtime.

## Highlights

| Capability | What it provides |
| --- | --- |
| Remote execution | Controlled shell command execution on your own Linux host. |
| AI-assisted coding | File inspection, code changes, patch application and test execution. |
| Persistent task registry | Task IDs, status, output, exit codes and task history. |
| Interactive terminal | PTY stdin, resize, output streaming and task termination. |
| Permission controls | Read-only, workspace-write and explicitly gated full-access modes. |
| Network controls | Network access disabled by default and governed by server policy. |
| MCP Apps | Embedded task dashboard and permission interface in compatible hosts. |
| Tenant scoping | Tenant-bound bearer-token configuration and tenant-scoped task visibility. |
| Personal secure tunnel | Each user creates and runs their own outbound tunnel connected to their own OpenAI account. |

## ChatGPT and Codex usage

AI Execution Runtime itself does not provide a model or a quota. It delegates
execution to Codex CLI and leaves reasoning to the connected AI client. If the
operator signs Codex CLI in with a supported ChatGPT account, Codex requests use
the applicable Codex usage allowance for that account. Limits vary by plan and
may change; demanding tasks can consume usage faster. API-key authentication is
a separate billing path. Check the current [Codex documentation](https://help.openai.com/en/collections/11369555-codex)
for supported sign-in methods and current limits.

This project does not bypass ChatGPT or Codex limits, grant free API usage, or
make usage unlimited. Users are responsible for their own OpenAI account,
Codex sign-in, tunnel credentials, ChatGPT MCP configuration and compliance
with the terms and usage policies of their chosen AI provider.

## Your installation, your infrastructure

Every user operates an independent installation:

1. Clone this repository onto your own computer or VPS.
2. Install and configure the runtime and Codex CLI on that same machine.
3. Sign in to Codex CLI using your own eligible ChatGPT account.
4. Create a secure MCP tunnel under your own OpenAI account and configure the
   tunnel client on your own machine.
5. Add that personal tunnel/MCP endpoint to your own ChatGPT account.
6. ChatGPT can then use the MCP tools to work with files and processes on the
   machine where you installed the runtime, subject to your local permissions.

The project does not host users' code, proxy their model requests, share a
central VPS, or manage their OpenAI credentials.

## Tools (MCP)

| Tool | Purpose |
| --- | --- |
| `exec_command` | Run a shell command (`bash -lc`) in the isolated execution sandbox. Returns `{task_id, session_id, status, stdout, stderr, exit_code, duration_ms, truncated, output_limit}`. Long-running commands return `status:"running"` + `task_id` before exit. |
| `write_stdin` | Continue an existing task: write stdin, resize PTY, terminate, or poll **new** output since the last read. Never creates a new process. |
| `apply_patch` | Codex-native patch (`*** Begin Patch` … `*** End Patch`). `success:true` only when files were actually written. |
| `task_list`, `task_get`, `task_output`, `task_cancel` | Task-manager views over the **same** registry the dashboard uses. |
| `permission_open` | Open the interactive permission settings for the current MCP session. |
| `permission_get`, `permission_set` | Read or update this session's Plan/Build mode, sandbox, network and Always Allow settings. |
| `permission_approve`, `permission_deny` | Approve or deny one pending permission request by task ID and expected version. |

Result protocol: stdout/stderr always separate, `exit_code` never faked,
errors are never reported as success, permission denials are returned as
`status:"awaiting_approval"` with a structured `approval` object. Approve or
deny the exact request from the MCP App UI; server-side flags still cap what
can be granted.

## Sandbox

Every command runs through the runtime’s bubblewrap sandbox, powered by Codex CLI:

- `SANDBOX_DEFAULT=workspace_write` (default): initial tenant profile when no
  saved profile exists; writes are limited to `WORKSPACE_ROOT`,
  `EXTRA_WRITABLE_ROOTS` and `/tmp`, with network disabled by default.
- `read_only`: filesystem read-only; `workspace_write`: restricted workspace
  writes; `full_access`: broad host access and therefore high risk.
- The authenticated tenant's saved permission profile is the effective ceiling
  for commands. `full_access` also requires `ALLOW_FULL_ACCESS=true`; any required
  escalation approval is bound to that specific task. A UI approval cannot
  override server policy or a lower tenant profile.
- Network permission is separately controlled by the tenant profile and server
  policy. Per-command `network:true` requests access only for that command and
  may require approval; it is rejected if the tenant or server policy disallows it.
  Full Access inherently includes network capability and cannot guarantee network
  isolation.
- **docker**: the sandbox drops supplementary groups, so `docker.sock` is
  inaccessible inside it — request `sandbox:"full_access"` and approve it in
  the MCP App UI (the server must have `ALLOW_FULL_ACCESS=true`).

Host prerequisites vary by Linux distribution and kernel security policy.
Bubblewrap may require unprivileged user namespaces to be available. Do not
disable or weaken AppArmor/SELinux globally to make the runtime work; review the
distribution-specific policy and apply the narrowest required change.

## Run

For a new Linux installation, follow [QUICKSTART.md](QUICKSTART.md):

```bash
git clone https://github.com/truongsontung/ai-execution-runtime.git
cd ai-execution-runtime
scripts/install.sh
npm start
```

The installer creates `.env` with a unique random bearer token and a workspace
under your home directory. `.env` is loaded automatically; service/shell
environment variables take precedence. Keep `.env` private (mode 600).

The default listener is `127.0.0.1:3001`. Change `MCP_PORT` if that port is
already in use. Keep `MCP_HOST` bound to loopback when using a local tunnel.

### Running under systemd

Install a user service with paths resolved for the current checkout:

```bash
scripts/install-service.sh
systemctl --user status ai-execution-runtime
journalctl --user -u ai-execution-runtime -f
```

Remove the unit without deleting your files or workspace with
`scripts/uninstall-service.sh`. Enable user lingering only if the service must
run without an interactive login.

For a persistent tunnel client, `scripts/install-tunnel-service.sh` installs
`ai-execution-runtime-tunnel.service` (after `scripts/setup-tunnel.sh` has
created the profile). It waits for the MCP port, follows runtime restarts
(`PartOf=`), and runs `scripts/run-tunnel.sh`, which derives the correct
`Bearer` Authorization header from `.env` — see
[QUICKSTART.md](QUICKSTART.md).

Configuration via `.env` or environment variables (see `.env.example`): `MCP_PORT`, `WORKSPACE_ROOT`,
`SANDBOX_DEFAULT`, `NETWORK_ACCESS`, `ALLOW_NETWORK_ACCESS`, `ALLOW_FULL_ACCESS`, `DEFAULT_TIMEOUT_MS`,
`YIELD_MS`, `OUTPUT_LIMIT_BYTES`, `MCP_AUTH_TOKEN`, `UI_TOKEN`,
`TENANT_ALLOWLIST` / `MCP_TENANT_TOKENS`, `ALLOW_INSECURE_LOCAL`.

## Connect through a secure MCP tunnel

See the official [OpenAI Secure MCP Tunnel guide](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels)
and [tunnel-client repository](https://github.com/openai/tunnel-client) for
current account permissions, tunnel setup and client configuration. Secure MCP
Tunnel is a private connection mechanism; it is not public plugin hosting or
public plugin distribution.

The remote tunnel workflow requires a tunnel supported by your MCP host and a
compatible tunnel client. `scripts/setup-tunnel.sh` configures an already
installed client; it deliberately does not download and execute an unverified
latest-release binary. Exact setup screens and availability depend on the
provider and account. Create your own tunnel and credentials; never reuse a
tunnel ID or key from another deployment.

1. Create a tunnel in the provider's control plane.
2. Create a runtime credential for the tunnel client.
3. Install the official `tunnel-client` from its official release/documentation
   and verify the artifact. Provide its runtime credential through a protected
   environment variable or file reference; never commit it to Git.
4. Configure the tunnel to forward to `http://127.0.0.1:3001/mcp`. The tunnel
   runtime key authenticates the tunnel client to OpenAI; `MCP_AUTH_TOKEN` is a
   separate local MCP credential injected by the tunnel client. They are not
   interchangeable.

```bash
scripts/run-tunnel.sh
```

In your ChatGPT account, add the remote MCP connection using the current
custom MCP connection flow and select your own tunnel. Keep connector-side
**Authentication = None / No authentication**. `scripts/run-tunnel.sh`
injects the local bearer token through `MCP_EXTRA_HEADERS` (and
`MCP_DISCOVERY_EXTRA_HEADERS`); do not configure a competing connector-side
Authorization header, and never put the OpenAI runtime key into the connector.
The ChatGPT account also needs the tunnel's workspace access (Read + Use).
Product labels and tunnel availability may change. The tunnel client
establishes an outbound connection; do not expose the local MCP listener to
the public internet as a shortcut.

If you run `tunnel-client` directly instead of `scripts/run-tunnel.sh` (for
example under systemd), configure the same header in the profile YAML or the
process environment. tunnel-client expands `env:`/`file:` references only as
the **whole** header value, so the referenced variable must contain the full
`Bearer <token>` value — pointing `Authorization` at the raw token sends it
without the `Bearer` scheme and the server rejects it with `401`:

```yaml
mcp:
  extra_headers:
    Authorization: env:MCP_AUTHORIZATION_HEADER
  discovery_extra_headers:
    Authorization: env:MCP_AUTHORIZATION_HEADER
```

with `MCP_AUTHORIZATION_HEADER="Bearer <MCP_AUTH_TOKEN value>"` in the
tunnel-client environment (for example via a systemd `EnvironmentFile`
pointing at your private `.env`). `scripts/run-tunnel.sh` derives this
variable automatically.

Read [SECURITY.md](SECURITY.md) before connecting a remote client. MCP requests
require a strong bearer token by default; query-string access tokens are not
accepted.

## Troubleshooting

- **`MCP authentication is not configured` at startup / service crash-loops**:
  the runtime found no strong `MCP_AUTH_TOKEN` (≥32 random bytes) and no
  tenant tokens. Run `scripts/install.sh` to create `.env` with a generated
  token (mode 600), or set the variable in the service environment.
  `scripts/install-service.sh` loads `.env` via `EnvironmentFile`; a bare copy
  of `.env.example` still has an empty token and will not start.
- **ChatGPT reports `UNAUTHORIZED` / access refused while direct local calls
  with the token succeed**: the browser token is fine and the tunnel hop is
  not delivering it. The server log `MCP auth rejected … bearer=…` line shows
  a safe fingerprint of what arrived: `absent` (tunnel static headers not
  applied — use the YAML/`MCP_EXTRA_HEADERS` form above),
  `non-bearer …` (header arrived without the `Bearer` scheme — point
  `Authorization` at a variable holding the full `Bearer <token>` value), or
  `bearer len=… sha256_12=…` that does not match your token (a competing
  connector-side Authorization header overrides the tunnel's — set connector
  Authentication to None). Compare fingerprints locally with
  `printf %s "$MCP_AUTH_TOKEN" | sha256sum` (first 12 hex chars, token length).
- **`Session terminated` after a restart**: expected. Sessions are stateful
  and in-memory; a restart ends them. Verify both services are `active` and
  the MCP port is listening, then reconnect or start a new chat. If the
  runtime itself is down, check the journal for the first fatal line instead
  of assuming a connector problem. A `server/discover … status=400` journal
  line during ChatGPT connection setup is normal (fallback to `initialize`).

## Dashboard (MCP App UI)

Open `http://127.0.0.1:3001/ui` — task list with live status, detail view with
incremental stdout/stderr, duration/exit code, stop button, history + filters.
The MCP App dashboard reads the **same** Task Manager registry as the MCP tools.
It can inspect tasks, stop owner-session tasks, and approve or deny pending
sandbox and network-escalation requests. Approval is bound to one immutable task,
tenant, scope and expected version; requests expire after 15 minutes. Denial
never executes the command. `full_access` and per-request network access remain
blocked unless the server operator has separately enabled `ALLOW_FULL_ACCESS=true`
or `ALLOW_NETWORK_ACCESS=true`; a UI approval cannot override those server-side
policies. The standalone `/ui` REST dashboard remains
loopback-only unless `UI_TOKEN` is set.

## Architecture notes

- One persistent `codex app-server --stdio` JSON-RPC child drives everything:
  `command/exec` (+ `/write` `/resize` `/terminate`) with `sandboxPolicy`,
  `timeoutMs`, `outputBytesCap`, streaming `outputDelta` notifications.
- `task_id` == Codex connection-scoped `processId`; exit codes and output are
  monitored **in the background** — ChatGPT never needs to poll just to learn
  that a task finished (the UI is notified via SSE).
- Approval requests from the engine (`execCommandApproval`,
  `applyPatchApproval`, `item/…/requestApproval`) are intercepted and **never
  auto-approved**.
- Excluded methods: `thread/*`, `turn/*`, `model/*`, `account/*` — nothing that
  would engage Codex's agent/model.
- Logs: `logs/ops.jsonl` (operations, secrets redacted),
  `logs/tasks-snapshot.json` (history survives restarts; running tasks are
  marked `failed: engine_restarted`).

## Limits

- Tool calls return within `YIELD_MS` (default 5 s) — tunnel deadline is 120 s.
- Output per stream capped by `OUTPUT_LIMIT_BYTES` (default 1 MiB);
  `truncated:true` reports cuts.
- Runtime restart terminates running tasks (Codex ties processes to the
  connection).

## Multi-session task collaboration

The task registry is shared by all MCP connections handled by this server process,
scoped by tenant. Each task records `owner_session_id`, `created_by`,
`last_modified_by`, `created_at`, `updated_at`, and a monotonic `version`.
The Streamable HTTP transport session ID is generated once at MCP initialize and
reused for that connection; it is not regenerated for each tool call.

All sessions in the same tenant may list tasks and read task details/output.
`task_cancel` and `write_stdin` control actions are owner-session-only. Output
reads use caller-supplied byte offsets (and per-session cursors for
`write_stdin`), so one client cannot consume another client's output. Optional
`expected_version` guards control operations against stale task state.

`created_by` remains null unless a verified user-principal provider is added.
An MCP connection ID identifies a connection, not a human account. Tenant
selection must use bearer tokens explicitly mapped to tenants with
`MCP_TENANT_TOKENS` (JSON token-to-tenant map; optionally include a verified
`user_id` or `principal_id`) and `TENANT_ALLOWLIST`; arbitrary caller-supplied
tenant headers are not trusted. Without a verified principal mapping,
`created_by` stays null. The legacy shared
`MCP_AUTH_TOKEN` maps to the default tenant only.

`apply_patch` obtains short-lived in-process leases for file paths named in the
patch. Arbitrary shell commands may also write files, but their touched paths
cannot be inferred reliably; the UI therefore warns about concurrent tasks in
the same working directory. For deployments with multiple Node workers or
server replicas, replace the in-memory task registry and file leases with a
shared transactional store/lock service before enabling cross-process sharing.

The standalone `/ui` operator dashboard is separately restricted to one configured
tenant (`UI_TENANT`, default `default`); its task list, detail, output, cancel and
live events are all tenant-filtered. The MCP App embedded in an MCP host uses the
calling MCP connection's tenant scope instead.

Pending permission requests are visible to MCP sessions in the same tenant.
`permission_approve` and `permission_deny` record the deciding MCP session and
timestamp. The current authentication model proves tenant membership, not a
human identity: if multiple people share one tenant credential, each of those
sessions can approve requests for that tenant. Add a verified principal / role
provider before treating approval as individual-user authorization.

### Tenant-shared permission settings

Call `permission_open` to display the Permission MCP App. The permission profile
is scoped to the authenticated tenant, not to an individual MCP transport
session. All MCP sessions authenticated as the same tenant read and use the same
profile. Changes made with `permission_set` are persisted to
`PERMISSION_PROFILES_PATH` (default: `logs/permission-profiles.json`) and survive
new MCP connections and runtime restarts. A newly connected session therefore
inherits the tenant's saved profile; it does not automatically reset to the
server defaults. A tenant with no saved profile is initialized from the server
configuration, including `SANDBOX_DEFAULT` and `NETWORK_ACCESS`.

The profile contains `mode` (`plan` or `build`), `sandbox` (`read_only`,
`workspace_write` or `full_access`), `network`, and `alwaysAllow`:

- `Plan Mode` is a hard tenant-wide restriction: shell commands are forced to
  `read_only`, network is disabled, and `apply_patch` is rejected.
- `Build Mode` permits requests up to the tenant's selected sandbox scope.
- `Always Allow` automatically approves eligible requests only when they are
  within the tenant profile and server policy. It does not authorize requests
  beyond the profile or bypass server-side limits.
- `permission_get` returns the saved tenant profile together with server limits.
  `permission_set` updates and persists the profile for all sessions in that
  tenant. Optional `session_id` identifies a live session belonging to the same
  tenant; it does not make the profile session-specific.

For `exec_command`, `sandbox` is a per-command choice. If omitted, the command
inherits the tenant's saved sandbox profile. An explicitly requested lower
scope (for example `workspace_write` while the tenant profile is `full_access`)
remains restricted for that command and does not modify the saved tenant profile.
A request above the tenant profile is rejected; a request that needs an
additional server-authorized escalation may wait in `awaiting_approval`. In
particular, `workspace_write` and `read_only` use restricted isolation where
`sudo` cannot elevate. Host administration (`sudo`, `/etc`, systemd, Docker)
requires explicitly requesting `sandbox: "full_access"`, and remains subject to
the tenant profile, `ALLOW_FULL_ACCESS`, and any required task approval.

The MCP tool descriptions and input schemas expose these operational rules
directly to MCP clients. Reading this README or the server source code is not a
runtime prerequisite for an AI client to use the tools correctly; this README
serves as project/operator documentation.

## Connecting ChatGPT, Gemini, Claude, and other MCP clients

Any MCP-compatible client can connect to this runtime over Streamable HTTP
(`/mcp`):

| Client | Transport & Auth | How to connect |
| :--- | :--- | :--- |
| **ChatGPT** | OpenAI Secure MCP Tunnel + static Bearer token (injected by `tunnel-client`) | Configure `scripts/setup-tunnel.sh` and `scripts/run-tunnel.sh`; set connector auth to **None** |
| **Gemini** (Connected Apps / custom MCP) | Cloudflare Tunnel (HTTPS) + OAuth 2.1 DCR + PKCE | Set `OAUTH_ISSUER_URL`, add `https://<domain>/mcp`, approve `/authorize` with `MCP_AUTH_TOKEN` |
| **Claude** (remote MCP connector / custom integration) | Cloudflare Tunnel (HTTPS) + OAuth 2.1 DCR + PKCE (or local HTTP/Bearer for local CLI/clients) | Same `https://<domain>/mcp` OAuth flow; leave Client ID/Secret empty so DCR registers automatically |
| **Antigravity CLI (`agy`) & local MCP clients** | Loopback HTTP (`http://127.0.0.1:3001/mcp`) + static `Authorization: Bearer <MCP_AUTH_TOKEN>` | `agy mcp add --header "Authorization: Bearer <TOKEN>" vps http://127.0.0.1:3001/mcp` |

### OAuth 2.1 DCR + PKCE flow

The HTTP MCP endpoint supports OAuth 2.1 Authorization Code with PKCE and
Dynamic Client Registration. Configure `OAUTH_ISSUER_URL` to the stable public
HTTPS origin (without a trailing slash). The server publishes:

- `/.well-known/oauth-protected-resource/mcp`
- `/.well-known/oauth-authorization-server`
- `/register`, `/authorize`, `/token`, and `/revoke`

When you add `https://<domain>/mcp` in Gemini or Claude, the client discovers
the metadata, registers itself via `/register`, and opens `/authorize` in your
browser. Enter your Runtime owner token (`MCP_AUTH_TOKEN`, read from `.env` via
`sed -n 's/^MCP_AUTH_TOKEN=//p' .env`) on the consent page to approve access.
The client then exchanges the authorization code and PKCE verifier at `/token`
for a short-lived `access_token` and persisted `refresh_token` automatically.

OAuth access tokens are short-lived, audience-bound to the configured `/mcp`
resource, stored hashed at rest, and accepted alongside existing static Bearer
tokens. Refresh tokens are persisted and retained across refreshes for
persistent linking (including Gemini Connected Apps). The OAuth store defaults
to `logs/oauth-store.json` with mode `0600`. See [QUICKSTART.md](QUICKSTART.md)
for step-by-step setup and troubleshooting.

## License

This project is licensed under the [MIT License](LICENSE). You may use, copy,
modify, merge, publish, distribute, sublicense and sell copies of the software,
subject to the license conditions. The software is provided without warranty.
