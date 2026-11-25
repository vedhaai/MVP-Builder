# Decisions

Short records. Format: date, decision, why.

- 2026-11-25: Approved by user: GitHub first through M9, Azure DevOps after; test-integrity guard also covers mvpb.json, CI files and test/lint config (mvpb.json read from baseline main); the user approves the design artifacts (not only the reviewer); package name `mvp-builder` for now.
- 2026-11-25: GitHub OAuth App created by user (device flow). Client ID `Ov23lissrmqiWMNBVCOt` (public identifier, no secret). CLI reads it from config/env `MVPB_GITHUB_CLIENT_ID`, with this as the dev default. Azure DevOps Entra app registration deferred until after M9.
- 2026-11-25: Spec wins over the product design PDF where they differ (GitHub OAuth App, local final testing, no `board sync`/`pr open` commands).
- 2026-11-25: M0: TypeScript pinned to 5.x because typescript-eslint does not yet support TS 7. No bundler: CLI built with tsc. pnpm 12, Node >=22. npm name `mvp-builder` is unclaimed (404 on registry).
- 2026-11-25: M1: before a repo exists, intake/plan drafts live in `.mvpb/draft/`; setup sets `setup.openspecDir` and later steps read/write there. `approve` and `design-approve` are explicit steps (design approval per user decision).
- 2026-11-25: M1: wave review comes before further stories once a wave is settled (blocked stories excluded); stories in later waves that do not depend on blocked ones still proceed. Stories are marked in_progress when `next` hands them out.
- 2026-11-25: M1: `exactOptionalPropertyTypes` removed from tsconfig (conflicts with zod optional types).
- 2026-11-25: M1 TODO before publish: `mvp-builder` depends on private `@mvpb/core`; needs bundling or publishing the packages (decide at publish time, M0 private publish still open).
- 2026-11-25: M2: Claude Code namespaces commands as /plugin:name only for plugins (docs: skills, plugins/loading). `mvpb init` writes a plugin at `<workspace>/.claude/skills/mvpb/` (plugin.json name "mvpb", skills/<cmd>/SKILL.md, roles/*.md) which loads after the folder is trusted and when the session is opened at the workspace root. Reviewer subagent at `.claude/agents/mvpb-reviewer.md` (tools: Read, Glob, Grep). CLAUDE.md contains `@AGENTS.md` so Claude Code reads the generated workspace instructions.
- 2026-11-25: M2: all commands set `disable-model-invocation: true`. Known limit: an agent can still run `mvpb done approve` through Bash; approvals are user-typed by convention only. Revisit (e.g. user-confirmed approval) in M3.
- 2026-11-25: M2: init does NOT write permission rules (Bash(mvpb:*)) into settings; the user will be prompted per mvpb command. Open question: offer opt-in `mvpb init --allow-mvpb`.
- 2026-11-25: M2 unverified: `claude` CLI is not installed on this machine, so `claude plugin validate` and a live /mvpb:start were not run. @file handling inside a skill is not documented, so the start skill tells the agent to read the file itself.
