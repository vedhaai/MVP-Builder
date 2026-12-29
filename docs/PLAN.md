# MVP Builder — PLAN

Status: APPROVED. Historical build plan; 1.x is released, see CHANGELOG.md. M0-M3 done, M4-M6 done (live GitHub confirmation, Actions run and docker path still pending, see DECISIONS). M14 done as a simulation (no live runs). All milestones except Azure DevOps are built. The original build spec (a PDF) is not stored in this repo; docs/DECISIONS.md records the decisions taken from it. Azure DevOps provider and the Azure preview deploy (M12, simulated only) are the open items.

## Open questions (default assumed)
| # | Question | Default |
|---|----------|---------|
| 1 | Provider order | GitHub first through M9, Azure DevOps added after (deviates from M4 doing both) |
| 2 | Guard covers mvpb.json, CI files, test/lint config; mvpb.json read from baseline main | Yes |
| 3 | Child processes run by CLI (install/test) get scrubbed env, no tokens | Yes |
| 4 | Who opens/merges PRs | `mvpb push` opens PR; `done` merges after provider check green |
| 5 | Design artifacts need user approval? | Reviewer only; scope-changing design requires re-approval |
| 6 | Keychain library | @napi-rs/keyring (verify maintained; record in DECISIONS.md) |
| 7 | Slash command form | Verify in M2 whether `/mvpb:x` needs a plugin; else project commands |
| 8 | npm package name | RESOLVED: published as `@vedhaai/mvp-builder` (release workflow publishes with provenance and attaches an SBOM) |
| 9 | OAuth client IDs (Entra app, GitHub OAuth App) | GitHub: RESOLVED, registered (public ID is the CLI default, override with `MVPB_GITHUB_CLIENT_ID`). Entra: not needed until Azure DevOps exists |
| 10 | Package manager/Node | pnpm, Node 22 LTS |

## Milestones (spec section 22)
Each: tasks -> files -> done criteria. Done criteria are the spec's "Done when" column.

- **M0 Foundation**: pnpm workspace + Turborepo, strict TS, eslint, vitest, CI; `mvpb --version`. Files: root configs, apps/cli, packages/*.
- **M1 Core state machine**: zod schemas, atomic state.json, actions.jsonl, story IDs, replan diff engine, next/done/status/verify on fakes. Files: packages/core, apps/cli.
- **M2 Claude Code adapter + workspace**: `mvpb init`, command files, reviewer subagent, stub step end to end. Files: packages/adapters/claude-code, packages/roles.
- **M3 Intake + plan**: product-spec.json, plan, `/mvpb:approve`.
- **M4 Providers + auth**: RepoHost/Board/CiStatus interfaces + fakes + contract tests; GitHub then Azure; keychain; credential-free git push.
- **M5 Setup questions**, **M6 Templates + CI**, **M7 Design + plan review**, **M8 Epics + stories**, **M9 Build loop + guard**, **M10 Resume/failures/escalation**, **M11 Quality gates**, **M12 Handover + deploy**, **M13 Autopilot (P1)**, **M14 Dogfood**.

Task detail for each milestone is expanded when it starts.

## Rules
One milestone at a time; tests/lint/typecheck; update this file and DECISIONS.md; conventional commits; stop and summarize.
