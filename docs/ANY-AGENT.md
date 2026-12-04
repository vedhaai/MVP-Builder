# Use any coding agent, any model

Run `mvpb init` once. Then open the folder in the coding agent you already use and type its start command. MVP Builder does not choose your agent or your model.

## Quick start

```bash
mkdir my-app && cd my-app
mvpb init
```

Open `my-app` in your agent and run its start command with your idea, or with `@file` to point at a requirements document:

| Agent | Start command | Mode to use |
|-------|---------------|-------------|
| Claude Code | `/mvpb:start "..."` | default |
| Codex | `$mvpb-start "..."` | default |
| Gemini CLI | `/mvpb:start "..."` | default |
| Cursor | `/mvpb-start "..."` | Agent chat |
| GitHub Copilot | `/mvpb-start "..."` | Agent mode in Copilot Chat |
| Continue | `/mvpb-start "..."` | **Agent** mode (Chat mode cannot run commands or edit files) |
| CrewAI | `mvpb run --agent crewai --requirement "..."` | runs from a terminal; it has no chat |

The other commands are the same in every agent, with that agent's prefix: `continue` (resume after a break), `status` (progress), `approve` (explains what is waiting for your approval) and `review`.

Approval is always yours. When a plan or design is ready, the agent tells you to run `mvpb approve` in your own terminal.

## Which model does it use?

Whichever model your agent is set to. `mvpb init` does not pick or change it. The model is a setting of the agent: your Copilot model, your Claude or Codex login, or the model you chose in Continue.

A long build needs a model that calls tools reliably. Small models (7B to 8B) often lose the thread. Prefer a larger coding model if you can.

## What `mvpb init` writes

Each agent reads its own files, so they sit side by side in the workspace without clashing.

| Agent | Files |
|-------|-------|
| Claude Code | `.claude/commands/mvpb/`, `.claude/agents/`, `.claude/skills/mvpb/`, `CLAUDE.md` |
| Codex | `.agents/skills/mvpb-*` |
| Gemini CLI | `.gemini/commands/mvpb/`, `GEMINI.md` |
| Cursor | `.cursor/commands/` |
| GitHub Copilot | `.github/prompts/`, `.github/copilot-instructions.md` |
| Continue | `.continue/prompts/`, `.continue/rules/` |
| CrewAI | `.crewai/mvpb_crew.py`, `.crewai/requirements.txt` |
| All of them | `.agents/mvpb/` (roles and design guides), `AGENTS.md` |

`AGENTS.md` is the shared instruction file. `CLAUDE.md` and `GEMINI.md` import it.

To write the files for only one agent, use `--agent`:

```bash
mvpb init --agent codex        # claude, gemini, cursor, copilot, continue or crewai
```

Run `mvpb init` again at any time (for example after upgrading) to regenerate the files. It keeps your build state.

## Using a model from Ollama

Ollama can run on your computer or on a server. Add `--ollama`:

```bash
mvpb init --ollama
```

In a terminal, it asks where Ollama is (press Enter for this computer, or paste a server address), asks for an API key only if the server refuses without one, and lets you pick a model.

What it sets up:

| Agent | What `--ollama` does |
|-------|----------------------|
| Continue | Writes `.continue/models/mvpb-ollama.yaml`. Pick the model in Continue's dropdown. |
| Claude Code | Writes the Ollama endpoint into `.claude/settings.local.json`. |
| Codex | Prints the command to start it: `codex --oss --local-provider ollama -m <model>` |
| Gemini CLI, Cursor, GitHub Copilot, CrewAI | Not configured. They use their own model settings. |

For scripts, skip the questions:

```bash
mvpb init --ollama my-model --ollama-host https://your-server:11434 --ollama-key <key>
```

`OLLAMA_HOST` and `OLLAMA_API_KEY` work in place of the flags. The key is written into `.continue/models/mvpb-ollama.yaml` in this workspace, so keep that folder out of any repo you share.

## Running without a chat (autopilot)

`mvpb run` drives an agent from the terminal through the whole build, one step at a time, and stops at every step that is yours.

```bash
mvpb run --agent claude --requirement "..."     # or: codex, gemini, crewai
```

Cursor, Copilot and Continue have no headless mode here. Use their start command in the app.

For CrewAI: install it (`pip install -r .crewai/requirements.txt`), set `MVPB_CREW_MODEL` (default `gpt-4o`) and that provider's API key, then run the command above.

## What is and is not verified

- **Verified:** `mvpb init` writes the files for every agent. CrewAI's runner was run end to end against a local Ollama model on a small task (it created a file and ran `mvpb`).
- **Not verified:** the file locations for Codex, Gemini CLI, Cursor, GitHub Copilot and Continue come from each tool's documentation and have not been checked against a live run of each. If an agent does not show the start command, check that agent's documentation for where it reads commands, and tell us.
- **Not verified:** a complete build with CrewAI, and complete builds on stacks other than the two shipped templates (React with Node/Express, and React with Django, both on Postgres).
