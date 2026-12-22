# Instructions for AI coding agents

This repository implements AI Execution Runtime, an MCP server that exposes a
controlled Linux execution environment through Codex CLI's app-server.

## Connected deployment identity

The currently connected deployment is a remote Linux VPS, not the user's local
computer or phone. Read `VPS_CONTEXT.md` before VPS operations and use the
`vps-operator` skill in `skills/vps-operator/SKILL.md` when available. Shell and
file operations through the connected execution tools target the VPS filesystem.
Keep this deployment context distinct from the repository's general
self-hosting documentation.

## Project boundaries

- The connected MCP client is the reasoning agent. Do not add Codex agent-loop
  or model-inference calls unless the project scope is explicitly changed.
- Keep MCP tool schemas and tool descriptions aligned with actual behavior.
- Preserve the single task registry shared by MCP tools and MCP Apps.
- Treat tenant identity as derived from authenticated token bindings, never
  from an untrusted caller-supplied tenant header.
- Keep server-side permission policy authoritative over UI approvals.

## Security expectations

- Default to loopback binding, a dedicated workspace, read-only or
  workspace-write sandboxing, and disabled network access.
- Never commit `.env`, credentials, tunnel keys, logs, snapshots or local state.
- Never place a real token, tunnel ID belonging to an operator, hostname or
  personal filesystem path in examples or documentation.
- Do not weaken authentication, sandbox boundaries or approval checks to make
  a demo easier.
- Validate path handling, symlinks, task ownership and tenant scoping when
  changing execution or file tools.

## Validation

Before proposing changes, inspect the relevant implementation and tests. Run
the project test suite and UI build checks when the environment permits. Report
tests that could not run; do not claim they passed.

## Documentation accuracy

Document only implemented behavior. Clearly distinguish current capabilities,
operator prerequisites and planned features. Codex and ChatGPT usage limits
are controlled by OpenAI and may change; never promise unlimited quota or free
API usage.
