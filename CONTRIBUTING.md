# Contributing

Thanks for considering a contribution to AI Execution Runtime.

## Before opening a pull request

1. Open an issue or discussion for substantial changes so the scope can be
   agreed before implementation.
2. Keep the BYOM/BYOOA boundary intact: every operator runs their own copy on
   their own machine/VPS with their own ChatGPT/OpenAI account, tunnel and
   credentials. Do not add a maintainer-hosted shared execution path.
3. Never commit `.env`, tunnel profiles, API keys, tokens, private keys, logs,
   task snapshots or personal workspace paths.
4. Preserve least-privilege defaults and explicit permission approvals. Any
   change to authentication, tenant boundaries, sandboxing, network access or
   full-access behavior needs tests and a security explanation.
5. Update README/QUICKSTART/SECURITY/FAQ when installation or security behavior
   changes.

## Local checks

```bash
npm ci
npm test
node scripts/build-ui.mjs
node scripts/verify-ui-build.mjs
bash -n scripts/*.sh
git diff --check
```

## Pull request expectations

- Explain the problem and the user-visible behavior change.
- Include tests for bug fixes and security-sensitive behavior.
- Document new environment variables and their safe defaults.
- Do not include real credentials in examples; use placeholders only.
- Avoid broad permissions or destructive defaults.
