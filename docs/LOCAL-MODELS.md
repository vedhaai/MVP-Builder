# Local models (Ollama)

No paid API is needed: `--ollama` points your coding agent at a model running on your own machine through [Ollama](https://ollama.com). Nothing leaves your computer.

**You need:** Ollama running (`ollama serve`) with at least one model pulled (for example `ollama pull qwen3-coder`). The server is `http://localhost:11434` unless you set `OLLAMA_HOST` or pass `--ollama-host <url>`.

| Agent | Local model | How |
|-------|-------------|-----|
| **Continue** (VS Code extension) | Yes | `mvpb init --agent continue --ollama` writes `.continue/models/mvpb-ollama.yaml` |
| Claude Code | Yes | `mvpb init --ollama` writes the Ollama endpoint into `.claude/settings.local.json` |
| Codex | Yes | `mvpb init --agent codex --ollama` prints the command: `codex --oss --local-provider ollama -m <model>` |
| Gemini CLI, Cursor, GitHub Copilot | No | Not configured: `--ollama` is refused for these agents. They use their own model settings. |
| CrewAI | Manual | Not configured by `--ollama`. Set `MVPB_CREW_MODEL=ollama/<model>` yourself. |

## Using a local model in VS Code with Continue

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

## Tips for local models

- **Pick a model that really calls tools.** In Ollama, `ollama show <model>` should list `tools`, and a test request should return a structured tool call, not JSON printed as text. Models that only print the call (some coder and base builds) will show code blocks and never run anything.
- **Fewer permission prompts.** In Continue's tools menu (the wrench icon above the input box), set read, create-file, edit-file, list and search to *Automatic*. Leave the terminal tool on *Ask first* if you want to approve shell commands.
- **Windows file encoding.** MVP Builder reads UTF-8, UTF-8 with a BOM, and UTF-16 files alike, because shell redirects on Windows write UTF-16. The rules file also tells the model to use file tools.
- **When a file fails its check**, `mvpb done` prints the errors plus the exact command that prints a valid example. `mvpb schema product-spec --example` and `mvpb schema plan --example` give a small file to copy and edit, and `mvpb next --json` carries a `hint` for the steps that need one.

For unattended local runs with Claude Code or Codex, see [Autopilot](https://github.com/vedhaai/MVP-Builder#autopilot).
