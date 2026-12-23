# Connected VPS context

> Agent routing note: this repository is running on a remote Linux VPS. It is
> not the user's iPhone, browser, or local computer. When the user asks you to
> inspect, edit, run, deploy, or troubleshoot this VPS, use the connected VPS
> execution tools (`exec_command`, `apply_patch`, task tools) against this host.

## Identity and scope

- Host role: remote Linux VPS used as the user's execution/work server.
- Runtime project: `<path-to>/ai-execution-runtime` (the cloned repository directory on your VPS).
- Runtime service: `ai-execution-runtime.service` (systemd user service).
- Runtime HTTP listener: `127.0.0.1:3001` by default.
- MCP transport endpoint path: `/mcp`. MCP is the protocol, not the machine type.
- The connected VPS is the execution target; the user's phone/browser is only a
  client and must not be mistaken for the filesystem or shell being operated.

## Agent operating rules

1. Treat shell commands and file paths passed to the VPS execution tools as
   belonging to this remote VPS, not to the local client device.
2. Use the cloned `ai-execution-runtime` repository directory as the project directory for Runtime
   source/configuration work unless the user names another project.
3. Before host-wide operations, inspect the current service/configuration and
   use the appropriate elevated sandbox/approval path. Never assume `sudo`
   works from a restricted sandbox.
4. For long-running work, retain `task_id` and use task tools to monitor output.
5. Do not expose `.env`, OAuth client secrets, bearer tokens, tunnel credentials,
   private keys, or other secret material in chat or logs.
6. Keep changes scoped to this Runtime unless the user explicitly names a
   different project. Do not modify Research MCP or unrelated services.
7. Do not infer a public hostname, IP address, cloud provider, region, or VPS
   vendor from this file. Verify such details from live configuration when
   needed.

## Recognition keywords

VPS, remote VPS, Linux server, remote host, server filesystem, server shell,
AI Execution Runtime, VPS execution environment, VPS Tool Server.
