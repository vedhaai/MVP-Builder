# Security policy

## Reporting a vulnerability

Please do not open a public issue for a security problem. Use GitHub's private reporting instead:
**Security tab > Report a vulnerability** on https://github.com/vedhaai/MVP-Builder/security/advisories/new.

Include what you found, the version (`mvpb --version`), and steps to reproduce. We aim to acknowledge a report
within 3 working days and to tell you what we will do within 10.

## Supported versions

Only the latest published release of `@vedhaai/mvp-builder` gets security fixes.

## How the tool protects you (and what it does not)

- The agent runs with limits on its commands, never with `--dangerously-skip-permissions`. How strict they are
  depends on the agent: Claude Code gets an allow-list and a deny-list (pushing, git remotes and config, publishing
  packages, teardown); Gemini CLI gets an allow-list of programs; Codex gets its workspace sandbox.
- The deny-list matches the start of a command, so another spelling (`git -C <folder> config ...`) is not caught.
- `git push` is also blocked inside git: in autopilot, and in Claude Code sessions in the workspace, every HTTPS
  and SSH push address is rewritten to one that does not exist and stored git credentials are not offered. A
  program that clears that setting, or a remote with its own push address (`pushurl`), gets round it. Branch
  protection on the server is what really guards `main`.
- Before the CLI uses your token in a repository, it checks that repository's git config against a list of
  ordinary settings and refuses otherwise. This does not cover your global git config, or a program that runs
  as you in the background while the CLI works.
- The agent gets an allow-list environment: its own API key and what a shell needs. Other variables are not passed
  unless you name them in `MVPB_AGENT_ENV_PASS`. Logins and tokens (GitHub, npm, cloud, SSH agent) are never passed.
- Tokens live in your OS keychain. Output is scrubbed of token-shaped text. The read rules for `.env`, key files
  and `~/.ssh` stop the agent's file tools, not a program it writes.
- It still lets the agent run build and test tools (`node`, `python`, `npm`, `pnpm`, `docker`, and so on), and those
  can run any code, as your user, with access to what you can access (the keychain included). Run autopilot in a throwaway folder, a dev container or a VM, and review what it builds.
- Codex gets network access in its sandbox so installs work; set `MVPB_CODEX_NETWORK=0` to turn that off.
