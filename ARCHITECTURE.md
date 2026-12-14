# Architecture

## Overview

```text
USER'S ChatGPT account
          |
          | User's personal custom MCP connection
          v
USER'S OpenAI secure MCP tunnel
          |
          | Outbound connection from user's own machine
          v
USER'S tunnel-client
          |
          +---- Task Manager / tenant-scoped task registry
          |
          v
USER'S AI Execution Runtime (MCP server + MCP Apps)
          |
          v
USER'S Codex CLI app-server (JSON-RPC over stdio)
          |
          v
USER'S sandboxed Linux subprocesses, workspace files and services
```

## Responsibilities

| Component | Responsibility |
| --- | --- |
| User's ChatGPT | Plans work, chooses tools and interprets results. |
| User's OpenAI tunnel | Provides a private remote path to that user's local MCP endpoint. |
| User's tunnel-client | Maintains the outbound tunnel connection from that user's machine. |
| User's runtime | Authenticates requests, enforces policy, manages tasks and exposes MCP tools. |
| User's Codex app-server | Starts and supervises execution processes under the requested sandbox policy. |
| User's computer/VPS | Provides that user's filesystem, installed software, compute and services. |

## Independent per-user deployment

There is no centrally hosted execution service in this project. Every adopter
clones and installs the software on a machine they own or administer, creates
their own OpenAI secure tunnel, configures their own ChatGPT MCP connection and
authenticates their own Codex CLI. The repository maintainer's infrastructure
does not participate in the user's request or execution path.

## Model inference and usage

The runtime does not invoke Codex's agent loop and does not perform model
inference. Codex CLI is used as an execution engine. The connected AI assistant
is the reasoning agent. When Codex CLI uses ChatGPT account authentication,
applicable Codex usage is governed by that account's plan and current limits.

## Security boundaries

- Bind the HTTP listener to loopback when using a local tunnel client.
- Require bearer-token authentication for remote MCP access.
- Use tenant-bound tokens rather than trusting caller-supplied tenant headers.
- Keep writable roots narrow and use a dedicated workspace.
- Keep full host access and network access disabled unless explicitly required.
- Treat the dashboard as an operator interface and protect any remote access.
- Do not share one tenant credential among users who require distinct approval
  identities; the current model authenticates tenant membership, not a human.

## Current scaling boundary

The task registry and patch leases are in-process. A single runtime process is
the intended deployment model. Multiple workers or replicas require a shared
transactional task store and distributed locking before cross-process task
collaboration is safe.
