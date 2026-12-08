# Architecture

MVP Builder is a pnpm workspace. The `mvpb` CLI is the state machine and the only thing allowed to change state, push code or measure results. The coding agent (Claude Code, Codex, Gemini CLI, Cursor, Copilot, Continue or CrewAI) is the worker: it reads the next step from the CLI, writes the files the step asks for, and reports back. The agent never gets a token and never pushes.

```mermaid
flowchart LR
  Agent["Coding agent<br/>(any of the supported agents)"] -- "mvpb next / done" --> CLI
  subgraph Workspace
    CLI["apps/cli<br/>@vedhaai/mvp-builder"]
    CLI --> Core["packages/core<br/>state machine, schemas, replan,<br/>review flow, design checks"]
    CLI --> Verify["packages/verify<br/>mvpb.json checks, measured verdicts"]
    CLI --> Adapter["packages/adapters/claude-code<br/>commands, subagents"]
    CLI --> Templates["packages/templates<br/>repo bootstrap, run guides"]
    CLI --> PCore["packages/providers/core<br/>Provider interface, fakes, redaction, git"]
    Adapter --> Roles["packages/roles<br/>role instructions, design guides"]
    PGitHub["packages/providers/github<br/>repos, board, protection, device flow"] --> PCore
    CLI --> PGitHub
  end
  CLI -- "keychain token" --> GitHub[("GitHub")]
  CLI -- "preview deploy (experimental)" --> Azure[("Azure")]
```

## Packages

| Package | Role |
|---|---|
| `apps/cli` | The `mvpb` command, published as `@vedhaai/mvp-builder`. Command groups are in `src/commands/`; `src/program.ts` wires them together. |
| `packages/core` | Pure logic with no network or git: the step machine (`engine.ts`), review and final-testing flow (`reviewFlow.ts`), replanning, schemas, design and readiness checks. State lives in `.mvpb/` and is written atomically. |
| `packages/verify` | Reads `mvpb.json` and runs the repo's checks so results are measured, not claimed. |
| `packages/roles` | The instructions each role (interviewer, designer, story planner, coder, reviewer, tester, supervisor) follows. Tool-neutral text. |
| `packages/adapters/claude-code` | Renders roles into Claude Code commands and subagents. Other agents are rendered by `apps/cli/src/agents.ts`. |
| `packages/providers/core` | The `Provider` interface (repo host, board, CI status), an in-memory fake, the shared contract tests, secret redaction and the git runner. |
| `packages/providers/github` | The GitHub implementation, including device-flow sign-in, rulesets and branch protection, and Projects. |
| `packages/templates` | What a new repo starts with (a README and `.gitignore` naming the chosen technology) and the technology-neutral run guide. There are no app templates: the agent's first story scaffolds the project. |

## Rules the design depends on

- **Ports, not globals.** `Engine` receives its file system and measurement through `Ports`, and the CLI receives its keychain, network and git through `Services`. Tests replace all of it with fakes, which is why nearly everything is testable without a network.
- **Measured, not reported.** The CLI runs the checks and asks the provider whether CI is green. An agent saying "tests pass" counts for nothing.
- **Agents are fenced in.** They get an allow-listed environment, no credentials, and all output passes through redaction before the agent sees it.
- **Every decision is logged** in [DECISIONS.md](DECISIONS.md), with the reason.
