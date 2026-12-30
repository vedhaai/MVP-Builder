# Changelog

User-visible changes to `@vedhaai/mvp-builder`. Decisions and their reasons are in [docs/DECISIONS.md](docs/DECISIONS.md).

## Unreleased
- Fix: an unattended build no longer stops when a coder edits one approved design file. The coder role now says not to, and the "approved files changed" message names only the files that changed, not all of them.
- Fix: the Claude agent's PowerShell write commands (`Add-Content`, `Set-Content`, `Out-File`, `New-Item`) were refused on Windows even though they were allowed. They run now; deleting stays off.
- Fix: the handover report's "Run it on your machine" section now shows the real setup commands for any package manager (it repeated `cd` for npm projects).

## 1.2.1
- Security: stronger protection of the GitHub token during the CLI's git calls. Upgrade to this version. The CLI now refuses to use your sign-in in a repository whose `.git/config` has settings outside the ordinary ones, and names them.
- Correction to 1.2.0: the block on the agent's `git push` does not cover a remote that has its own push address (`pushurl`). Protect `main` on GitHub.

## 1.2.0
- Security: `git push` by the agent now fails however it is written (for example `git -C <folder> push`, which the permission rules did not catch). Applies to every autopilot agent, and to Claude Code sessions in the workspace after running `mvpb init` again. Stored git credentials are not offered to the agent either, so a dependency from a private git repository will not install during a build.
- Node.js 22.12 or higher is now required (the old claim of Node 20 was never tested, and a dependency already needed 22.12).

## 1.1.2
- Fix (Windows): autopilot could not start when `claude` was installed through npm (`claude.cmd`): "The command line is too long". The permission rules are now passed to Claude Code in a temporary settings file.
- Security: the check for secrets before a push now also reads renamed files and what was typed in while resolving a merge conflict, treats `.envrc` as a secret file (also in `mvpb adopt`), and refuses the push when it cannot read the history instead of letting it through. `mvpb audit` reports the history as not checked in that case.
- Security: git hooks and the file-system monitor are off during the CLI's authenticated git calls, so a script in the project cannot read the GitHub token.
- Fix: a check that runs past its time limit is now stopped together with everything it started. Before, a dev server or a test watcher could leave `mvpb done` waiting with no end.

## 1.1.1
- No user-visible changes: internal restructuring and more CI checks.

## 1.1.0
- Continue an existing project: when you choose to keep existing code, `/mvpb:start` runs the new `mvpb adopt`. Setup copies the code into the new repos before the first commit (without `.git`, dependencies, build output or secrets). The interviewer writes `baseline.md`, the first story records the baseline instead of scaffolding, and existing features get stories that cover them.

## 1.0.3
- Fix: `mvpb approve` can accept an approved file that was edited later. It lists the changed files and records your acceptance, instead of saying there is nothing to approve while `verify` keeps failing.
- Fix: when you say to continue with a file that is not code, `start` uses it as the requirement.

## 1.0.2
- `mvpb init` accepts a folder that already has files. The new `mvpb scan` sorts it into empty, existing code or other files, and `/mvpb:start` reviews it with you first: it asks whether to continue existing code, and asks before removing any other file.

## 1.0.1
- New command `mvpb audit`: a plain-language check of the built project, measured by the CLI from the files and the git history, not reported by an agent. It looks for leaked secrets (also in history), `.env` handling, the repo basics (README, CI, runbook, Dependabot, SECURITY.md, CODEOWNERS, PR template) and, when the profile involves people's data, `docs/compliance.md`, a privacy policy and code for deleting an account and exporting data. It prints counts of needed and recommended items and a to-do list, never letter grades, and says it is not a certification. `--json` for scripts; exits 1 when a needed item is missing.
- The handover report has a new section, "Things only you can do": a lawyer reads the legal text, placeholders are replaced, the domain and https, and for an app with a server the cloud account, a spending alert, a backup-restore test, alerts and email authentication, plus the human step each compliance rule cannot automate (data agreements, the 72-hour breach clock, the payment self-assessment, a named privacy contact).
- The agent can no longer read the owner's secrets: `.env` files (not `.env.example`), key and certificate files, `credentials.json` and the usual home-folder secrets (`~/.ssh`, `~/.aws`, tokens) are denied to its Read tool, and the shell commands that print them are denied too. In the workspace settings for Claude Code and Cursor, and in autopilot runs. Checked against a real Claude Code run.
- Risk questions in plain words: the interviewer now asks six yes/no questions (card payments, users in the EU or UK, in India, children's data, health data, AI on user data) and saves the answers under "Risk answers" in `requirement.md`. Setup reads them, and plain wording in the requirement ("take payments with Stripe", "customers in the EU", "patient portal"), to switch the right compliance rules on without asking. New rules: DPDP (India), CCPA/CPRA (California), LGPD (Brazil) and children's data, alongside GDPR, HIPAA, SOC 2 and PCI. Static sites are still not asked.
- `mvpb push` now looks through everything it would send (every commit, so a key added and removed in the same push is still caught) for secrets, and refuses before any network call: provider keys (GitHub, Anthropic, OpenAI, Google, AWS, npm, GitLab, Stripe, Slack), private keys, a password in a URL to a real host, and files such as `.env`, `*.pem` and `credentials.json`. It names the file, line and kind and never prints the value. Test databases on localhost and `.env.example` are fine; a known fake can carry `mvpb:allow-secret` on its line.

## 1.0.0
- Autopilot: the agent is told to fix what `mvpb done` reports and commit before running it again, so a failing story is not blocked by five identical retries.
- The CI report given to the agent starts at the failing step's last error and leaves out package-manager chatter and the runner's clean-up lines.
- Fix: when the required CI check fails, the CLI now fetches why (failed check, and the relevant end of its log, with secrets removed) and gives it to the agent. Before, the agent was told to "read the failure there" without being able to open GitHub, so it retried blind until the story blocked.
- The GitHub device code (and its link) is shown at once while the start-of-run check waits for you to sign in.
- The start-of-run check now also treats "GitHub rejected the token" as signed out, and starts the sign-in then, instead of carrying on and failing at the first board or CI call.
- Autopilot now waits out a Claude subscription limit ("You've hit your 5-hour limit · resets 7:10pm (Asia/Kolkata)", weekly limits, dates, time zones) and resumes by itself. Before, this message was not recognized and the run stopped.
- Autopilot: the agent is told to run one simple command per call and to use `git -C <repo>` instead of `cd` then git, because Claude Code refuses a folder change combined with git when nobody can approve it. This was the cause of stories that never finished in live runs.
- Autopilot: the agent may now run the everyday commands of a PowerShell session (moving around, reading and writing files, waiting, starting a dev server, asking localhost whether it is up); deleting and the wider network stay refused. When a step cannot finish because Claude Code refused a command, the stop message now names the command.
- Fix: the same test-tool output folders no longer block starting or finishing a story ("has uncommitted changes. Commit or discard them").
- Fix: folders that test tools write (`test-results`, `playwright-report`, `coverage`) and a project forgot to ignore no longer stop a run as "uncommitted changes that belong to no story".
- Fix: a freshly created board could fail `verify` with "board item not found" because GitHub's issue list lags behind issues created a moment ago (seen in a live run). A missing item is now looked up again a few times before it counts as missing. The repeated "is deprecated" lines GitHub's API adds to responses are no longer printed on every call.
- Autopilot asks for every permission once, at the start: before the first agent step `mvpb run` checks git and the GitHub sign-in (starting the one-time device-code sign-in right there if needed) and the agent sign-in, and refuses to start if one is missing, so a run no longer stops halfway for a login. After that you only approve the plan and the design. `--skip-preflight` turns the check off.
- First stable release. From here the commands, options, the `mvpb.json` and workspace file shapes and the slash command names change in a breaking way only in a new major version. Nothing was removed or renamed since 0.13: it is the 0.13.2 behavior plus the fixes below.
- Autopilot: resuming at intake no longer asks for the requirement again when an earlier run saved it. When it gives up on a step it now says why (what `mvpb done` reported and the agent's last message). A failed review is no longer mistaken for a step the agent left undone. With the setup defaults accepted, intake and plan are told not to decide the stack, so a plan cannot announce a static site that setup then contradicts.
- The autopilot chat command now says which stack setup will use by default, asks once before adding "static site" to a brochure-style requirement, and tells the chat agent not to start a new workspace, change the requirement or take over the build when a run stops.
- Autopilot: when the agent finishes a step's files but never gets to `mvpb done` (a denied command, a spent turn limit), autopilot now runs `mvpb done` itself once instead of redoing the whole step. If it reports problems, they go into the agent's next prompt so it fixes exactly those. Stories are left to the agent, because failed checks count toward blocking a story.
- Fix (Windows): autopilot steps never finished because Claude Code runs shell commands through its PowerShell tool there, and only `Bash(...)` commands were allowed, so `mvpb done` was refused and the same step was retried over and over. Every allowed command now has a PowerShell twin, and the denied list (git push, publish, recursive delete and so on) covers PowerShell too.
- Autopilot now finds the agent's program when it is not on PATH (for example in the VS Code chat): Claude Code from the session itself or its editor extension, Codex and Gemini CLI from their editor extension or a global npm install. It reads the same sign-in as the chat. Set `MVPB_CLAUDE_PATH`, `MVPB_CODEX_PATH` or `MVPB_GEMINI_PATH` to point at a specific program.
- Removed the unused built-in app templates (Node/Express, Django, static site). Since 2026-12-01 the CLI has not generated apps from them: the agent scaffolds the project in the first story. The published package gets smaller. The "generated app" security headers entry below applied to those templates only.
- Security: on Windows the agent CLIs (`claude`, `codex`, `gemini`) are no longer started through a shell with the prompt on the command line, which let shell characters in a prompt run commands. Real programs are started directly; `.cmd` shims get the prompt on stdin and only safe, quoted arguments.
- Dependencies: dev-only `cross-spawn` and `minimatch` pinned to patched versions (no known advisories in `pnpm audit`).
- Security: the agent now gets an allow-list environment (its API key plus what a shell needs) instead of everything except known tokens. Pass more on purpose with `MVPB_AGENT_ENV_PASS=NAME,NAME`. Claude Code also gets an explicit deny list (`git push/remote/config/clone`, publishing, registry logins, `mvpb destroy`, `rm -rf`). `MVPB_CODEX_NETWORK=0` turns off Codex's sandbox network access.
- Security: output scrubbing now also covers Anthropic, OpenAI, Google, AWS, npm, GitLab, Stripe and Slack keys, JWTs, private keys, connection strings and passwords in URLs. `--ollama-host` warns when the server is another machine over plain http.
- CI audits shipped dependencies, uses read-only permissions and pins actions to commit SHAs; Dependabot and `SECURITY.md` added.
- Security: generated apps (Node and Django) send no-sniff, no-store and CSP headers, limit wrong-password tries to 10 per 15 minutes (429), and no longer answer faster for unknown emails. The Django template uses a random secret key outside production instead of a fixed one, and sends HSTS in production.

## 0.13.0
- Autopilot: `mvpb run --login` uses the coding agent's own sign-in (Claude Code, Codex or Gemini CLI) instead of an API key. Off by default; the agent's API key variables are withheld in that mode so they cannot win over the sign-in. `--claude-login` is kept as an alias. CrewAI and `--ollama` cannot be combined with it.
- Autopilot: `--wait-for-approval` waits at the plan and design approval for you to run `mvpb approve` in your own terminal, then carries on by itself (`--max-approval-wait-hours`, default 24). Autopilot still never approves for you.
- Autopilot: in sign-in mode, a usage limit that names no reset time is retried every 30 minutes (up to `--max-usage-wait-hours`) instead of stopping.
- New autopilot chat command for every agent (`/mvpb:autopilot`, `$mvpb-autopilot`, `/mvpb-autopilot`): you only approve the plan and the design. Claude Code, Codex and Gemini start `mvpb run`; Cursor, Copilot and Continue (no headless mode) keep the same promise inside the chat. Run `mvpb init` again in an existing workspace to get it.

## 0.10.5
- `LICENSE` now names the copyright holder (Vedha AI) instead of the Apache-2.0 template placeholder. No code changes.

## 0.10.4
- License changed from MIT to Apache-2.0 (copyright Vedha AI). Versions up to 0.10.3 remain MIT. `LICENSE` and `NOTICE` ship in the package.

## 0.10.3
- Fewer permission prompts: `mvpb init` now writes each agent's settings (Claude Code `.claude/settings.json`, Gemini CLI `.gemini/settings.json`, Cursor `.cursor/cli.json`, Copilot `.vscode/settings.json`) so file edits and the workflow's commands (mvpb, git, pnpm/npm, test tools) run without asking. Only the plan and design approvals need the user. `git push`, `mvpb destroy`, `git reset --hard` and `rm -rf` stay blocked. Existing settings are kept.
- Continue / local models: the rules file now says the requirement is not a task to build (run `mvpb next --json` first, write only listed outputs, wait for plan approval), forbids falling back to the terminal when a file tool fails, and the init hint explains setting Continue's file tools to Automatic to stop repeated Accept prompts.
- `mvpb init` with no `--agent` now writes the files for every supported agent at once. Open the folder in Claude Code, Codex, Gemini CLI, Cursor, GitHub Copilot or Continue and run that agent's start command; the model is whatever the agent is set to use. `--agent <name>` still writes just one.
- Hosted Ollama is one step: `mvpb init --agent continue --ollama` asks where Ollama is (this computer or a server address) and for an API key if the server refuses without one; `--ollama-key` / `OLLAMA_API_KEY` do the same in scripts, and the key is written into the Continue model file.
- CrewAI support: `mvpb init --agent crewai` writes a small runner (`.crewai/mvpb_crew.py`) and `mvpb run --agent crewai` drives a one-agent crew through the build, one fresh process per step, with file tools confined to the workspace and an allow-listed shell (no `git push`, no shell operators). Pick the model with `MVPB_CREW_MODEL` and use that provider's API key.
- Local models: output files are read as UTF-8, UTF-8 with BOM or UTF-16, so a spec written by a Windows shell redirect no longer looks corrupted.
- Local models: a failed intake or plan check now prints the command that gives a valid example, `mvpb schema product-spec|plan --example` prints a small valid file, and `mvpb next --json` carries a `hint` for those steps.
- Continue: `.continue/rules/mvpb-local-model.md` gives small models eight short rules (follow `mvpb next --json`, one step at a time, file tools not shell redirects, no invented skills or steps).
- Continue support: `mvpb init --agent continue` writes `/mvpb-*` prompts and rules under `.continue/`; with `--ollama` it also writes a local Ollama model block, so the VS Code Continue extension (Agent mode) can drive a build.
- Local models: `mvpb init --ollama [model]` and `mvpb run --ollama [model]` use a model from your Ollama server with Claude Code or Codex, no API key needed.
- Generated projects no longer fail on every branch: the coder is told that deploy workflows are manual (or main-only and self-skipping) and that a "docker" CI job needs a verified Dockerfile; the integrity guard flags any workflow that uses cloud credentials or secrets on push/PR.
- CI now also runs on pushes to `master`.
- A release workflow publishes to npm with provenance when a `v*` tag is pushed.
- Agent environment: one shared blocklist that also drops registry, cloud and git-auth credentials.
- Internal: setup, checks, board, preview, test, ci and review commands moved out of program.ts.
- Test that the role prompt names every file the production-readiness gate requires.

## 0.7.1
- Do not wait for a CI check on a new project's design PR.
- Production standards, production profile questions and the readiness gate.
