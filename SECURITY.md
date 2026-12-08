# Security policy

## Reporting a vulnerability

Please do not open a public issue for a security problem. Use GitHub's private reporting instead:
**Security tab > Report a vulnerability** on https://github.com/vedhaai/MVP-Builder/security/advisories/new.

Include what you found, the version (`mvpb --version`), and steps to reproduce. We aim to acknowledge a report
within 3 working days and to tell you what we will do within 10.

## Supported versions

Only the latest published release of `@vedhaai/mvp-builder` gets security fixes.

## How the tool protects you (and what it does not)

- The agent runs with an allow-list of commands, never with `--dangerously-skip-permissions`. Pushing, git remotes
  and config, publishing packages and teardown are denied to it.
- The agent gets an allow-list environment: its own API key and what a shell needs. Other variables are not passed
  unless you name them in `MVPB_AGENT_ENV_PASS`. Logins and tokens (GitHub, npm, cloud, SSH agent) are never passed.
- Tokens live in your OS keychain. Output is scrubbed of token-shaped text.
- It still lets the agent run build and test tools (`node`, `python`, `npm`, `pnpm`, `docker`, and so on), and those
  can run any code. Run autopilot in a throwaway folder, a dev container or a VM, and review what it builds.
- Codex gets network access in its sandbox so installs work; set `MVPB_CODEX_NETWORK=0` to turn that off.
