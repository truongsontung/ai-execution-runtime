# FAQ

## Does this provide an AI model?

No. AI Execution Runtime is an MCP execution server. The connected AI client
does the reasoning. Codex CLI's app-server is used to execute commands and
manage subprocesses; the runtime does not run Codex's agent/model loop.

## Can I use my ChatGPT subscription instead of an OpenAI API key?

Codex CLI supports ChatGPT account sign-in for eligible accounts. When that
authentication method is used, Codex activity is subject to the Codex allowance
and limits for the account and plan. API-key usage is billed separately. Check
the current OpenAI Codex documentation because availability and limits can
change. This project does not bypass limits or provide unlimited usage.

## Does it work only with ChatGPT?

The server exposes MCP over Streamable HTTP. Other MCP-compatible clients may
connect if they support the transport, authentication and any required MCP App
features. Client compatibility can vary.

## Does it use the project maintainer's VPS?

No. You clone and install AI Execution Runtime on your own computer or VPS.
Your ChatGPT account, OpenAI tunnel, tunnel-client, Codex CLI sign-in, files and
execution processes are all yours. The maintainer does not provide a shared VPS
or central execution service.

## Do I create my own OpenAI tunnel and ChatGPT connection?

Yes. Each user creates and configures a personal secure MCP tunnel under their
own OpenAI account, runs the tunnel-client on the same computer/VPS as their
runtime, and adds the resulting personal MCP connection to their own ChatGPT
account. The tunnel runtime key and local `MCP_AUTH_TOKEN` are separate
credentials with different purposes. Never use another user's tunnel ID, key
or account credentials.

## Does a public GitHub repository make this a public ChatGPT plugin?

No. Repository visibility and ChatGPT connector distribution are separate.
OpenAI Secure MCP Tunnel is for private MCP connections and does not support
public plugin submission or distribution. A public ChatGPT integration would
need a separately designed, stable, publicly reachable HTTPS MCP endpoint and
its own security review. See the official [Secure MCP Tunnel guide](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels).

## Does it expose SSH or open an inbound port?

The recommended remote pattern is to bind your own MCP server to loopback and
use your own outbound secure tunnel. Your tunnel-client establishes the remote
connection; do not expose your MCP port directly to the public internet without
an independently reviewed security design.

## Can the AI run sudo or administer the whole VPS?

Not by default. Restricted sandbox modes do not grant host administration.
Full access is a high-risk mode that must be enabled by the server operator and
is subject to the configured approval policy. Prefer a dedicated workspace and
least privilege.

## Is usage unlimited because Codex runs on my VPS?

No. The VPS supplies the execution environment, not model inference quota.
Codex usage remains subject to the authentication method, plan and applicable
limits. VPS compute, storage and network costs are separate.

## Is there a one-command installer?

Yes. `scripts/install.sh` prepares a Linux installation, creates a private
`.env` with a unique bearer token, installs dependencies and runs checks.
Optional systemd user-service helpers are provided. Review `QUICKSTART.md` and
`SECURITY.md` before connecting a remote client.

## Why UNAUTHORIZED or Session terminated after a restart?

`Session terminated` after a runtime restart is expected: MCP sessions are
stateful and held in memory, so restarting ends them. Reconnect or start a
new chat once both services are up again. `UNAUTHORIZED` from ChatGPT while
local authenticated calls succeed usually means the tunnel is not delivering
the local bearer header (missing `Bearer` scheme, static headers not applied
in profile mode, or a competing connector-side Authorization header). Keep
connector Authentication at None and see the Troubleshooting section in
`README.md`; the server logs a safe fingerprint of rejected credentials.

## Can multiple users share one runtime?

The runtime has tenant-scoped task visibility and token-to-tenant mappings.
However, users sharing one tenant credential share the tenant's permissions
and approval authority. Use separate tenant credentials and review the current
identity limitations before multi-user deployment.

## Is the public repository open source?

Yes. This project is licensed under the MIT License; see `LICENSE` for the
full terms. The software is provided without warranty.
