<p align="center">
  <a href="https://github.com/vedhaai/MVP-Builder">
    <img src="https://cdn.jsdelivr.net/npm/@vedhaai/mvp-builder@0.10.4/assets/header.png" alt="MVP Builder: turn a plain-language requirement into a working, tested MVP, driven from your coding agent" width="100%" />
  </a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@vedhaai/mvp-builder"><img alt="npm version" src="https://img.shields.io/npm/v/@vedhaai/mvp-builder?style=flat-square&color=eb741d" /></a>
  <img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-181820?style=flat-square" />
  <a href="https://www.npmjs.com/package/@vedhaai/mvp-builder"><img alt="npm total downloads" src="https://img.shields.io/npm/dt/@vedhaai/mvp-builder?style=flat-square&color=181820&label=downloads" /></a>
  <img alt="Node.js 20 or higher" src="https://img.shields.io/badge/node-%E2%89%A520-181820?style=flat-square" />
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#see-it-in-action">See it in action</a> ·
  <a href="#how-a-build-runs">How it works</a> ·
  <a href="#autopilot">Autopilot</a> ·
  <a href="#commands">Commands</a> ·
  <a href="#contributing">Contributing</a>
</p>

# MVP Builder

**Describe the product you want. Get a working, tested app in your own GitHub repos.**

`mvpb` is a command-line tool that drives your coding agent (Claude Code) through a whole product build: it interviews you, plans the work, designs the app, builds it story by story, tests it and hands it over. The CLI is the state machine and the referee. The agent writes code, but it never holds your tokens, never merges, and never decides whether its own work passed.

```text
→ requirement in, running app out
→ you approve two things: the plan and the design
→ every story is built in a fresh agent context
→ every result is measured by the CLI, never self-reported
→ your repos, your board, your code: nothing is hidden in a service
```

## See it in action

```text
You:  /mvpb:start "A team task tracker where managers assign tasks and members update their status"

      intake    asks only what is missing, writes the product spec (requirements R1, R2, ...)
      plan      features, epics and phases that cover every requirement

You:  mvpb approve                    # in your own terminal: the plan is yours to approve

      setup     a few questions (each with a default: frontend, backend, database, extra libraries, scale, tenancy, compliance, cloud), then your repos and board; your agent scaffolds the app in the first story
      design    architecture, data model, API contract, page map, design system, test scenarios

You:  mvpb approve                    # the design, after a fresh reviewer has judged it

      stories   12 small stories in waves, created on your GitHub board
      build     one story, one branch, one fresh agent: checks run, pull request opened, merged
      review    after each wave, a reviewer who never saw the code checks the result
      test      a browser test for every scenario, on a fresh environment

The project is done.
You can start the server now and check it yourself:
  cd team-task-tracker
  docker compose up -d --wait
  ...
Thank you from MVP Builder.
```

<details>
<summary><strong>What does the design look like?</strong></summary>

<br />

Before any code is written, the designer commits to an art direction in `design-system.md`: who the product is for, a palette taken from its subject (with contrast-checked light and dark values), the type, the layout of the key pages, and the one memorable thing that makes it look like *this* product. It also writes the empty, loading and error states with real copy.

While building, the agent runs `pnpm shots`, which screenshots every page in light and dark at desktop and phone width, and scores them against a nine-point design rubric. The reviewer scores them again.

</details>

<details>
<summary><strong>What do the specs look like?</strong></summary>

<br />

Every requirement gets scenarios in plain WHEN/THEN form, and every scenario later becomes a browser test:

```markdown
### Requirement R2: A manager can assign a task to a team member

#### Scenario: Assigning a task
- **WHEN** a manager creates a task and picks a member as the assignee
- **THEN** the task appears on that member's board with the manager's name on it
```

</details>

## Why MVP Builder

- **The agent can't mark its own homework.** `mvpb done` runs install, migrations, lint, typecheck, unit tests and end-to-end tests itself and reads the reports. A missing report, zero tests or a single failure is a failed step, whatever the agent said. Weakening a test is flagged and needs a written reason from a fresh reviewer.
- **Fresh context for every story.** One long chat degrades. Here each story, review and design phase runs in a new agent context and returns only a short summary, so the last story gets the same attention as the first.
- **You stay in control of the two decisions that matter.** The plan and the design are approved by you, in your own terminal. An agent cannot approve for you.
- **Secrets stay out of the agent's reach.** Your GitHub token lives in the OS keychain. Only the CLI pushes, opens pull requests and merges.
- **It survives interruptions.** State is recorded in the CLI and in git. Close the laptop, hit a usage limit or lose `.mvpb/`, and it picks up where it left off (`mvpb verify --rebuild` recovers state from the board and git).
- **You get a real project.** Your repos, a project board with epics, features and stories, pull requests, CI, tests, a handover report and a run guide.

### How it compares

**vs. asking an agent for the whole app in one chat.** One chat has no plan to check against, no independent tests and no memory beyond its context window. MVP Builder keeps the plan, the board and the test results outside the agent, and rebuilds a clean context for each piece of work.

**vs. app generators and templates.** A template gives you the same app every time. MVP Builder starts from a solid template (auth, migrations, CI, a design system) and then builds *your* features on top of it, each one traced from requirement to story to scenario to passing test.

**vs. doing it all by hand.** It is the process of a careful small team (product spec, design review, small pull requests, CI, final testing) run for you, with every decision written down.

## Quick start

**You need:** Node.js 20 or higher, git, a GitHub account, and a coding agent: [Claude Code](https://claude.com/claude-code), Codex, Gemini CLI, Cursor, GitHub Copilot, Continue or CrewAI. The generated app needs Node.js 22, [pnpm](https://pnpm.io) and Docker (for the local database).

Install the CLI:

```bash
npm install -g @vedhaai/mvp-builder
```

Sign in to GitHub (the token goes to your OS keychain, never to the agent), and check what the account can do:

```bash
mvpb login github
mvpb provider-check github --yes
```

Create a workspace for your coding agent and open it there:

```bash
mkdir my-app && cd my-app
mvpb init                    # every agent at once (default): open the folder in any of them
mvpb init --agent codex      # or just one: claude, gemini, cursor, copilot, continue, crewai
```

| Agent | Command style | Files written |
|-------|---------------|---------------|
| Claude Code | `/mvpb:start` | `.claude/` (commands, subagents, roles), `CLAUDE.md` |
| Codex | `$mvpb-start` | `.agents/skills/mvpb-*`, `.agents/mvpb/`, `AGENTS.md` |
| Gemini CLI | `/mvpb:start` | `.gemini/commands/mvpb/`, `.agents/mvpb/`, `GEMINI.md`, `AGENTS.md` |
| Cursor | `/mvpb-start` | `.cursor/commands/`, `.agents/mvpb/`, `AGENTS.md` |
| GitHub Copilot | `/mvpb-start` | `.github/prompts/`, `.github/copilot-instructions.md`, `.agents/mvpb/`, `AGENTS.md` |
| CrewAI | `mvpb run --agent crewai` | `.crewai/mvpb_crew.py`, `.crewai/requirements.txt`, `.agents/mvpb/`, `AGENTS.md` |
| Continue | `/mvpb-start` | `.continue/prompts/`, `.continue/rules/`, `.continue/models/` (with `--ollama`), `.agents/mvpb/`, `AGENTS.md` |

`AGENTS.md` is the shared instruction file; `CLAUDE.md` and `GEMINI.md` import it. The agents read their own files, so they sit side by side in one workspace without clashing. Run `mvpb init` again at any time (for example after upgrading) to regenerate the files; it keeps your build state.

Where to start in each agent:

| Agent | Mode to use |
|-------|-------------|
| Claude Code, Codex, Gemini CLI | default |
| Cursor | Agent chat |
| GitHub Copilot | Agent mode in Copilot Chat |
| Continue | **Agent** mode (Chat mode cannot run commands or edit files) |
| CrewAI | no chat: run `mvpb run --agent crewai --requirement "..."` from a terminal |

The other commands are the same in every agent, with that agent's prefix: `continue` (resume after a break), `status` (progress), `approve` (explains what is waiting for your approval) and `review`.

Only Claude Code runs the heavy roles in fresh subagents; the others work through the same loop in one session. Now talk to your agent (examples use Claude Code's syntax):

- `/mvpb:start "describe the product you want"` (or `/mvpb:start @requirements.md` to point at a document)
- `/mvpb:continue` to resume after a break
- `/mvpb:status` to see progress

When the plan and the design are ready, the agent will tell you to run `mvpb approve` in your own terminal. Between the two approvals you answer a few setup questions once (where the repos live, one repo or three, the technology, the production profile), each with a suggested default. After the design approval, the rest runs on its own.

> [!TIP]
> Prefer to let it run unattended? `mvpb run --requirement "..."` drives your agent headless through the whole build (`--agent claude|codex|gemini`). See [Autopilot](#autopilot).

## Which model does it use?

Whichever model your agent is set to. MVP Builder does not choose your agent or your model, and `mvpb init` does not pick or change it. The model is a setting of the agent: your Copilot model, your Claude or Codex login, or the model you chose in Continue.

A long build needs a model that calls tools reliably. Small models (7B to 8B) often lose the thread. Prefer a larger coding model if you can.

## Local models (Ollama)

No paid API is needed: `--ollama` points your coding agent at a model running on your own machine through [Ollama](https://ollama.com). Nothing leaves your computer.

**You need:** Ollama running (`ollama serve`) with at least one model pulled (for example `ollama pull qwen3-coder`). The server is `http://localhost:11434` unless you set `OLLAMA_HOST` or pass `--ollama-host <url>`.

| Agent | Local model | How |
|-------|-------------|-----|
| **Continue** (VS Code extension) | Yes | `mvpb init --agent continue --ollama` writes `.continue/models/mvpb-ollama.yaml` |
| Claude Code | Yes | `mvpb init --ollama` writes the Ollama endpoint into `.claude/settings.local.json` |
| Codex | Yes | `mvpb init --agent codex --ollama` prints the command: `codex --oss --local-provider ollama -m <model>` |
| Gemini CLI, Cursor, GitHub Copilot | No | Not configured: `--ollama` is refused for these agents. They use their own model settings. |
| CrewAI | Manual | Not configured by `--ollama`. Set `MVPB_CREW_MODEL=ollama/<model>` yourself. |

### Using a local model in VS Code with Continue

1. Install the **Continue** extension in VS Code, and start Ollama.
2. Create an empty folder (`init` refuses a folder that already has files) and set it up:

   ```bash
   mkdir my-app && cd my-app
   mvpb init --agent continue --ollama            # lists your installed models and asks which one
   mvpb init --agent continue --ollama qwen2.5:7b # or name one (it must be installed)
   ```

   With no name, one installed model is used automatically; with several, you pick from a numbered list (this needs a terminal, so in a script pass the name).

   **Ollama on a hosted server?** Run the same command. In a terminal, `init` asks where Ollama is: press Enter for this computer, or paste the server address. If the server needs an API key it asks for that too. In a script, pass `--ollama-host https://your-server:11434` and `--ollama-key <key>` (or set `OLLAMA_HOST` and `OLLAMA_API_KEY`). The key is written into `.continue/models/mvpb-ollama.yaml` in this workspace only.
3. Open the folder in VS Code and open the Continue chat. Pick your model in the model dropdown and switch the chat to **Agent** mode: plain Chat mode cannot run `mvpb` or edit files, and the build needs both.
4. Run `/mvpb-start "describe the product you want"` (or `/mvpb-start @requirements.md`), then `/mvpb-continue` to resume, `/mvpb-status` for progress, `/mvpb-approve` when a plan or design is ready.

`init` writes these Continue files into the workspace:

| File | Purpose |
|------|---------|
| `.continue/prompts/mvpb-*.md` | The slash commands (`start`, `continue`, `status`, `approve`, `review`), each marked `invokable: true` |
| `.continue/rules/mvpb.md` | An always-on rule carrying the workspace instructions (same text as `AGENTS.md`) |
| `.continue/rules/mvpb-local-model.md` | Eight short, strict rules for small models: follow `mvpb next --json`, one step at a time, copy `mvpb schema <name> --example`, create files with file tools (never shell redirects), and claim success only when `mvpb done` says OK, and stop and report if `mvpb` itself fails |
| `.continue/models/mvpb-ollama.yaml` | Your Ollama model: provider `ollama`, the host you chose, roles `chat`, `edit` and `apply`, capability `tool_use` |
| `.agents/mvpb/`, `AGENTS.md` | The role files and design guides the commands read |

The model file is only written when you pass `--ollama`. Running `init` again in the same workspace regenerates the files (use it to switch models).

> [!NOTE]
> Continue works the whole build in one chat session (it has no subagents), and `mvpb run` cannot drive it. Small local models (7B-8B) often struggle with long agent loops; expect retries, and prefer a larger coding model with tool-use support if your hardware allows. The Continue file locations are written from Continue's documentation and have not been checked against every Continue release.

**Tips for local models**

- **Pick a model that really calls tools.** In Ollama, `ollama show <model>` should list `tools`, and a test request should return a structured tool call, not JSON printed as text. Models that only print the call (some coder and base builds) will show code blocks and never run anything.
- **Fewer permission prompts.** In Continue's tools menu (the wrench icon above the input box), set read, create-file, edit-file, list and search to *Automatic*. Leave the terminal tool on *Ask first* if you want to approve shell commands.
- **Windows file encoding.** MVP Builder reads UTF-8, UTF-8 with a BOM, and UTF-16 files alike, because shell redirects on Windows write UTF-16. The rules file also tells the model to use file tools.
- **When a file fails its check**, `mvpb done` prints the errors plus the exact command that prints a valid example. `mvpb schema product-spec --example` and `mvpb schema plan --example` give a small file to copy and edit, and `mvpb next --json` carries a `hint` for the steps that need one.

For unattended local runs with Claude Code or Codex, see [Autopilot](#autopilot).

## How a build runs

<p align="center">
  <img src="https://cdn.jsdelivr.net/npm/@vedhaai/mvp-builder@0.10.4/assets/workflow.png" alt="The fifteen steps of a build: intake, plan, your approval, setup, design, plan review, your approval, publish, stories, board sync, build, wave review, final testing, final review and handover" width="100%" />
</p>

| # | Step | Who | What happens |
|---|------|-----|--------------|
| 1 | Intake | Agent | Reads your requirement, asks only what is missing, saves it verbatim, writes the product spec. |
| 2 | Plan | Agent | Features, epics and phases; every requirement must be covered. |
| 3 | Approve | **You** | `mvpb approve` in your own terminal. |
| 4 | Setup | CLI | Platform, repos, layout (one repo or three), then one question each for frontend, backend and database, one per extra library category (ORM, UI, styling, state, auth) and the production profile (expected scale, tenancy, compliance, cloud). Anything your requirement names is used without asking. Creates the repos with a README and .gitignore; the app itself is scaffolded in the first story. |
| 5 | Design | Agent | Architecture, data model, OpenAPI contract, page map, design system, WHEN/THEN specs. |
| 6 | Plan review | Reviewer | A fresh-context review against your original words, including design quality. |
| 7 | Approve | **You** | You read the findings and approve the design. |
| 8 | Publish design | CLI | Branch, pull request, required check, merge. |
| 9 | Stories | Agent | Small stories in waves; wave 0 is the foundation (schema, auth, contract, design tokens, CI). |
| 10 | Board sync | CLI | Epics, features and stories appear on your board. |
| 11 | Build | Agent per story | One story, one branch, a fresh agent. The CLI runs the checks, pushes, opens the PR and merges. |
| 12 | Wave review | Reviewer | After every wave merges. |
| 13 | Final testing | Agent + CLI | A browser test per scenario, a role check per user type, an accessibility check per page, on a fresh environment. |
| 14 | Final review | Reviewer | Every requirement has a merged story, a scenario and a passing test, or you descoped it. Also a production-readiness review of eight areas (security, scalability, reliability, cost, performance, accessibility, testing, infrastructure) and a check that the Dockerfile, CI, infra and docs files exist. A pass is refused while any critical finding is open. |
| 15 | Handover | CLI | Report, local run guide, and the instructions to start the server. |

<details>
<summary><strong>What the CLI checks on every story</strong></summary>

<br />

`mvpb done <story>` runs, in order: **install → migrate → lint → typecheck → unit tests → end-to-end tests**. It then compares against the branch point and flags weakened tests, edited CI or test configuration, and committed secrets. A flag stops the story until a fresh reviewer accepts it with a written reason. A story that fails its checks five times is blocked, and you decide (`mvpb unblock <story> --note "guidance"`).

</details>

<details>
<summary><strong>What you get in your repos</strong></summary>

<br />

- **Technology:** any frontend, any backend and any database. If your requirement names them ("a Vue frontend, a Django API and MongoDB"), those are used without asking. Anything it does not name, setup asks for, each with a default and a "something else" option where you type your own (for example Elixir Phoenix or Cassandra). Suggested choices: React, Next.js, Vue, Angular, Svelte, Node (Express, NestJS, Fastify), Django, FastAPI, Flask, Spring Boot, ASP.NET Core, Go, Rails, Laravel, Rust; PostgreSQL, MySQL, SQLite, MongoDB, SQL Server, Redis, DynamoDB; or no backend at all for a static site.
  - Your coding agent scaffolds the project in the first story, in the technology you chose. The CLI measures every stack the same way, through the `mvpb.json` that story writes (`mvpb schema mvpb` prints its shape), so nothing is hard-wired to one language.
  - **Extra libraries:** an ORM (Prisma, Drizzle, SQLAlchemy, Hibernate, EF Core, GORM, ...), a UI library (MUI, Chakra, Ant Design, shadcn/ui, Vuetify, ...), styling (Tailwind, Bootstrap, Sass), state (Redux Toolkit, Zustand, TanStack Query, Pinia, NgRx) and auth (Passport, Auth.js, Auth0, Clerk) are asked as separate questions, skipped when named in your requirement, and wired in properly: the ORM's own migrations, the UI library's theme carrying your design tokens. Known libraries that do not fit your stack are rejected at setup.
  - Every app keeps one API contract (health, register, login, logout, me, session cookie), whatever the technology.
- **Production profile:** setup asks expected scale (small, growth, large), single or multi-tenant, compliance (GDPR, HIPAA, SOC 2, PCI or your own) and cloud (Azure, AWS, GCP, self-hosted). The answers are written to `openspec/production-profile.md` and decide what is mandatory: queues, caching and autoscaling for growth, a multi-region plan for large, tenant isolation for multi-tenant, the controls each compliance rule needs, and the infrastructure-as-code tool for your cloud.
- **Production standards:** every app is built to a production baseline, not a demo: OWASP protections, server-side authorization, validated input, rate limits, secure headers, migrations, health checks, structured logs, a production Dockerfile, CI, infrastructure as code, a runbook and a readiness checklist. Before handover a reviewer scores eight areas and the CLI checks the files exist; the build is not handed over while a critical finding is open.- **Layout:** one monorepo, or three repos (spec, web, api), your choice at setup.
- **Quality built in:** lint, typecheck, unit tests, Playwright end-to-end tests with axe accessibility checks in light and dark, GitHub Actions CI, Docker and Docker Compose, infrastructure as code for your cloud.
- **A design system:** tokens for color, type, space, radius and shadow in light and dark; a component library; a `/styleguide` page; a screenshot script for visual review.
- **Documentation:** the product spec, the design, the traceability matrix, the decisions you made, and a handover report.
- **Migrations:** always through your technology's own tool, applied on every story check from a fresh database.

</details>

## Autopilot

`mvpb run` drives a coding agent in headless mode (`--agent claude`, `codex`, `gemini` or `crewai`; Cursor, Copilot and Continue have no headless mode here, use their `/mvpb-start` command in the app) through the whole build, one step at a time, each in a fresh session. It stops at every step that is yours.

```bash
export ANTHROPIC_API_KEY=...        # your own key from the Anthropic Console
# --agent codex needs OPENAI_API_KEY; --agent gemini needs GEMINI_API_KEY
mvpb run --requirement "A team task tracker ..." --accept-setup-defaults
```

It stops for the plan approval, then for the design approval; run `mvpb run` again after each. The long last stretch, from publishing the design to the handover, needs no one.

| Option | What it does |
|--------|--------------|
| `--requirement <text\|@file>` | The product requirement, for the first step. |
| `--accept-setup-defaults` | Accept every default in the setup questions. |
| `--ollama [model]` | Use a local Ollama model instead of an API key (`--agent claude` or `codex` only; not Gemini). Omit the name to pick from the installed models. |
| `--ollama-host <url>` | Ollama server (default `$OLLAMA_HOST` or `http://localhost:11434`). |
| `--max-budget-usd <n>` | Stop when the agent has spent this much. |
| `--max-usage-wait-hours <n>` | If a usage or token limit says when it resets, wait up to this long and resume by itself (default 12). |
| `--max-turns <n>` | Turns the agent may use for one step (default 60). |
| `--max-iterations <n>` | Stop after this many steps (default 500). |

**CrewAI:** install it first (`pip install -r .crewai/requirements.txt`), set `MVPB_CREW_MODEL` (default `gpt-4o`) and that provider's API key, then run `mvpb run --agent crewai --requirement "..."`.

It rides out API outages and rate limits, waits for CI, and waits out a usage limit that names its reset time. Autopilot authenticates with your API key only; it does not use a subscription login. Codex and Gemini report no cost, so `--max-budget-usd` and `--max-turns` do not apply to them.

## What is and is not verified

- **Verified:** `mvpb init` writes the files for every agent. CrewAI's runner was run end to end against a local Ollama model on a small task (it created a file and ran `mvpb`).
- **Not verified:** the file locations for Codex, Gemini CLI, Cursor, GitHub Copilot and Continue come from each tool's documentation and have not been checked against a live run of each. If an agent does not show the start command, check that agent's documentation for where it reads commands, and tell us.
- **Not verified:** a complete build with CrewAI, and complete builds on stacks other than the two shipped templates (React with Node/Express, and React with Django, both on Postgres).

## Commands

Most of the time you only need the slash commands in Claude Code. The CLI commands behind them:

| Command | What it does |
|---------|--------------|
| `mvpb init [dir]` | Create the workspace and write the commands and roles for your agent (`--agent claude|codex|gemini|cursor|copilot|continue|crewai`; Claude Code also gets subagents; `--ollama [model]` sets a local Ollama model for claude, codex or continue). Safe to run again after an upgrade. |
| `mvpb login github` / `logout` | Sign in or out; the token is kept in the OS keychain. |
| `mvpb provider-check github` | Check what the account can do (creates and removes a throwaway private repo and project). |
| `mvpb next` | Verify the workspace, then say what the next step is. |
| `mvpb done <step or story>` | Finish a step or a story; the CLI validates and measures. |
| `mvpb status` | Progress, current step and story, blocked stories, pause reason. |
| `mvpb approve` | Approve the plan or the design (only works in an interactive terminal). |
| `mvpb run` | Autopilot. |
| `mvpb board sync` | Create or update the epics, features and stories on the board. |
| `mvpb replan <file>` | Change the plan after the fact (keep, modify, split, add, remove stories). |
| `mvpb unblock <story>` | Retry a blocked story with your guidance. |
| `mvpb verify [--rebuild]` | Reconcile state against reality; `--rebuild` recovers `.mvpb/` from the board and git. |
| `mvpb handover` | Write the handover report and run guide and finish the build. |
| `mvpb preview` | Optional: deploy a preview to Azure (no stored secrets, one removable resource group). |

Run `mvpb --help` for everything.

## Updating

```bash
npm install -g @vedhaai/mvp-builder@latest
cd my-app && mvpb init        # refreshes the commands, roles and subagents in an existing workspace
```

## Usage notes

**Closing the terminal is fine.** Everything that matters is in git, on the board and in `.mvpb/`. Run `/mvpb:continue` (or `mvpb run`) to carry on.

**Usage limits.** In autopilot, a limit that names its reset time is waited out automatically, as long as the terminal stays open. In an interactive Claude Code session, run `/mvpb:continue` after the limit resets.

**Existing projects keep their old `mvpb.json`.** New builds get the migrate check and the newest design system; to update an older project, copy the changes from a freshly generated one.

## Troubleshooting

| Symptom | What to do |
|---------|------------|
| `mvpb next` says the workspace does not match | Run `mvpb verify`. If `.mvpb/` was lost or edited, `mvpb verify --rebuild` recovers it from the board and git. |
| A story is blocked | `mvpb status` shows why. Fix the cause, then `mvpb unblock <story>` with your guidance. |
| Autopilot stopped on a usage limit | If the limit names a reset time and the terminal is open it resumes by itself. Otherwise run `/mvpb:continue` after the reset. |
| Handover refuses with "not production ready" | An area in `reports/readiness.json` has an open critical finding. The coder fixes it and the reviewer checks again; handover waits until every area passes. |
| Sign-in problems | `mvpb logout` then `mvpb login github`. `mvpb provider-check github` shows what the account can do. |
| Upgraded and commands look old | Run `mvpb init` in the workspace again. |

## Documentation

→ [Product and build plan](https://github.com/vedhaai/MVP-Builder/blob/master/docs/PLAN.md)<br />
→ [Decision log](https://github.com/vedhaai/MVP-Builder/blob/master/docs/DECISIONS.md): every choice and why it was made

## Contributing

MVP Builder is a pnpm workspace:

```text
apps/cli                 the mvpb command (published as @vedhaai/mvp-builder)
packages/core            the state machine, schemas and design checks
packages/roles           the instructions each role follows
packages/adapters        Claude Code integration (commands, subagents)
packages/verify          the checks the CLI runs and measures
packages/templates       the app template and run guides
packages/providers       GitHub (Azure DevOps is planned)
```

```bash
pnpm install
pnpm build
pnpm test
pnpm lint
node scripts/verify-templates.mjs all    # renders the template and runs its own tests (needs Docker)
```

Please read the [decision log](https://github.com/vedhaai/MVP-Builder/blob/master/docs/DECISIONS.md) before changing behavior, and add a line when you decide something.

## License

Apache-2.0, see [LICENSE](LICENSE) and [NOTICE](NOTICE).
