/**
 * The coding agents MVP Builder can work with. Claude Code has its own adapter package (commands,
 * subagents in .claude/). The others get the same workflow as plain files: the roles and design
 * guides under .agents/mvpb/, the commands in the folder that agent reads, and AGENTS.md (GEMINI.md
 * for Gemini CLI). They have no project subagents, so the loop runs each step in the main session.
 * File locations are from each tool's docs and unverified against a live run (see docs/DECISIONS.md).
 */
import {
  CLI_STEP_INSTRUCTIONS, COMMON_RULES, DESIGN_CRAFT, DESIGN_INSPIRATION, ROLE_INSTRUCTIONS, ROLE_NAMES, UI_DESIGN_SKILLS, WORKSPACE_AGENTS_MD,
  renderClaudeCode, type GeneratedFile,
} from "@mvpb/adapter-claude-code";
import { CREW_DIR, CREW_REQUIREMENTS, CREW_SCRIPT } from "./crewai.js";

export const AGENT_IDS = ["claude", "codex", "gemini", "cursor", "copilot", "continue", "crewai"] as const;
export type AgentId = (typeof AGENT_IDS)[number];

export interface AgentSpec {
  id: AgentId | "all";
  label: string;
  /** Where the role files and design guides are written, workspace-relative. */
  rolesDir: string;
  /** Whether the agent has project subagents (fresh context per heavy role). */
  subagents: boolean;
  /** How a user types a command in this agent, e.g. "/mvpb:start". */
  command(name: string): string;
  /** What to tell the user after `mvpb init`. */
  openHint: string;
  render(): GeneratedFile[];
}

const CLAUDE_DIR = ".claude/skills/mvpb";
const SHARED_DIR = ".agents/mvpb";

function loop(rolesDir: string, cmd: (n: string) => string): string {
  return `Core loop. Carry on by yourself until something is genuinely the user's.
1. Run \`mvpb next --json\`. If it reports \`verify-failed\`, show the issues and stop.
2. Read the role file named in the result: ${rolesDir}/roles/<role>.md (or roles/cli.md) and follow it with the common rules it carries. Do that one step and write exactly the output files listed. Read only what the step needs. Do not read other roles' files.
3. Run \`mvpb done <step>\` (or \`mvpb done <story-id>\` for a story). If it fails, fix what it reports and retry.
4. Repeat without waiting for the user, through stories, waves and reviews. For a reviewer step, act only as the reviewer: read the original requirement.md first, change no code, and save the review JSON where the CLI says. If a step reports WAITING for CI or the required check, wait about a minute with a short shell sleep, then run \`mvpb next --json\` again; if it says a story is awaiting merge, run \`mvpb done <story-id>\`. Stop waiting after about 30 minutes.
   Stop only when the step's role is \`user\` (approvals, setup questions), when the result is \`paused\`, a story is blocked after 5 failed attempts, or the build is \`complete\`. Then tell the user exactly what they need to do.
   When the build is \`complete\`, \`mvpb next\` (without --json) prints the closing message. Show it to the user exactly as printed.

Never push code yourself (use \`mvpb push\`), never edit .mvpb/, never ask for tokens.
(If you need to resume after a closed session or a limit, ${cmd("continue")} does the same loop.)`;
}

function commandSet(rolesDir: string, cmd: (n: string) => string) {
  return [
    {
      name: "start",
      description: "Start an MVP build from a prompt or a requirement document",
      hint: "<prompt or @file>",
      body: (args: string) => `The user's requirement: ${args}

If the requirement starts with @, it is a file path: read that file as the requirement.
Begin the build now.

${loop(rolesDir, cmd)}`,
    },
    {
      name: "approve",
      description: "Approve the current plan or design",
      body: () => `Approval is given by the user, not by you. Run \`mvpb next --json\` and look at the step.
- If it is \`approve\` or \`design-approve\`: summarize what is about to be approved, then tell the user to run \`mvpb approve\` in their own terminal (it needs an interactive terminal, and you cannot run it for them). Do not try to work around this. After they have approved, they run ${cmd("continue")}.
- Otherwise tell the user there is nothing to approve right now, and show \`mvpb status\`.`,
    },
    {
      name: "continue",
      description: "Resume the build in a new session",
      body: () => `Resume after a closed session or a limit. \`mvpb next\` verifies the workspace first (branches, board items, PRs, tokens, checks).

${loop(rolesDir, cmd)}`,
    },
    {
      name: "status",
      description: "Show build progress",
      body: () => "Run `mvpb status` and summarize: progress %, current step and story, blocked stories, pause reason.",
    },
    {
      name: "review",
      description: "Run the reviewer with a clean mind",
      body: () => `Act only as the reviewer. Read ${rolesDir}/roles/reviewer.md. Run \`mvpb next --json\` to get the checkpoint and its output file. You are read-only: do not modify code.`,
    },
  ];
}

/** Role files, design guides and the workspace instructions, with paths and command names adapted to one agent. */
function sharedFiles(rolesDir: string, cmd: (n: string) => string): GeneratedFile[] {
  const adapt = (t: string) =>
    t
      .replaceAll(CLAUDE_DIR, rolesDir)
      .replace(/\/mvpb:(\w+)/g, (_m, n: string) => cmd(n))
      .replace(/the mvpb-reviewer subagent/g, "a reviewer pass (act only as the reviewer)")
      .replace(/mvpb-reviewer/g, "reviewer");
  return [
    ...ROLE_NAMES.map((r) => ({ path: `${rolesDir}/roles/${r}.md`, content: adapt(`${ROLE_INSTRUCTIONS[r]}\n\n${COMMON_RULES}\n`) })),
    { path: `${rolesDir}/roles/cli.md`, content: adapt(`${CLI_STEP_INSTRUCTIONS}\n\n${COMMON_RULES}\n`) },
    { path: `${rolesDir}/design-inspiration.md`, content: adapt(DESIGN_INSPIRATION) },
    { path: `${rolesDir}/design-craft.md`, content: adapt(DESIGN_CRAFT) },
    { path: `${rolesDir}/design-skills.md`, content: adapt(UI_DESIGN_SKILLS) },
    { path: "AGENTS.md", content: adapt(WORKSPACE_AGENTS_MD) },
  ];
}

const CODEX: AgentSpec = {
  id: "codex",
  label: "Codex",
  rolesDir: SHARED_DIR,
  subagents: false,
  command: (n) => `$mvpb-${n}`,
  openHint: "Open this folder in Codex (CLI or IDE), then run $mvpb-start <prompt or @file>.",
  render() {
    const cmd = this.command;
    const skills = commandSet(SHARED_DIR, cmd).map((c) => ({
      // Codex skills: .agents/skills/<name>/SKILL.md, invoked as $name. The user's request follows the name.
      path: `.agents/skills/mvpb-${c.name}/SKILL.md`,
      content: `---\nname: mvpb-${c.name}\ndescription: ${c.description}. Use only when the user types $mvpb-${c.name}.\n---\n\n${c.body("the text the user typed after $mvpb-start")}\n`,
    }));
    return [...sharedFiles(SHARED_DIR, cmd), ...skills];
  },
};

const GEMINI: AgentSpec = {
  id: "gemini",
  label: "Gemini CLI",
  rolesDir: SHARED_DIR,
  subagents: false,
  command: (n) => `/mvpb:${n}`,
  openHint: "Open this folder in Gemini CLI, then run /mvpb:start <prompt or @file>.",
  render() {
    const cmd = this.command;
    // .gemini/commands/mvpb/<name>.toml is namespaced as /mvpb:<name>; {{args}} is what the user typed.
    const toml = commandSet(SHARED_DIR, cmd).map((c) => ({
      path: `.gemini/commands/mvpb/${c.name}.toml`,
      content: `description = ${JSON.stringify(c.description)}\nprompt = '''\n${c.body("{{args}}")}\n'''\n`,
    }));
    return [...sharedFiles(SHARED_DIR, cmd), ...toml, { path: "GEMINI.md", content: "@./AGENTS.md\n" }];
  },
};

const CURSOR: AgentSpec = {
  id: "cursor",
  label: "Cursor",
  rolesDir: SHARED_DIR,
  subagents: false,
  command: (n) => `/mvpb-${n}`,
  openHint: "Open this folder in Cursor (agent chat or cursor-agent), then run /mvpb-start <prompt or @file>.",
  render() {
    const cmd = this.command;
    // .cursor/commands/<name>.md: plain markdown; whatever follows the command in chat is appended to the prompt.
    const commands = commandSet(SHARED_DIR, cmd).map((c) => ({
      path: `.cursor/commands/mvpb-${c.name}.md`,
      content: `${c.body("the text the user typed after the command")}\n`,
    }));
    return [...sharedFiles(SHARED_DIR, cmd), ...commands];
  },
};

const COPILOT: AgentSpec = {
  id: "copilot",
  label: "GitHub Copilot",
  rolesDir: SHARED_DIR,
  subagents: false,
  command: (n) => `/mvpb-${n}`,
  openHint: "Open this folder in VS Code with Copilot Chat in agent mode, then run /mvpb-start <prompt or @file>.",
  render() {
    const cmd = this.command;
    // .github/prompts/<name>.prompt.md are Copilot prompt files, run as /<name> in chat.
    const prompts = commandSet(SHARED_DIR, cmd).map((c) => ({
      path: `.github/prompts/mvpb-${c.name}.prompt.md`,
      content: `---
agent: agent
description: ${c.description}
---

${c.body("the text the user typed after the command")}
`,
    }));
    // Copilot reads AGENTS.md too; copilot-instructions.md points it there.
    return [
      ...sharedFiles(SHARED_DIR, cmd),
      ...prompts,
      { path: ".github/copilot-instructions.md", content: "Follow the instructions in AGENTS.md at the workspace root.\n" },
    ];
  },
};

/**
 * Short, strict rules for small local models. Long instructions get lost in an 8B-30B model's context, so
 * this file is brief and every line is something a small model got wrong in practice: inventing steps or
 * skills, answering in chat instead of calling a tool, writing files through the shell (on Windows that
 * gives UTF-16 and broken quotes), and claiming success before the CLI said so.
 */
export const LOCAL_MODEL_RULES = `---
name: MVP Builder, working rules for small models
alwaysApply: true
---

These rules matter most. Follow them exactly.
0. The user's requirement is NOT a task for you to build. Your first action is always to run \`mvpb next --json\`. Do not create a website, app, folder or source file from the requirement. Early steps only write the files listed under "outputs" (interview, product spec, plan), then the user must approve the plan. Code is written only in a later story step that \`mvpb next --json\` gives you, inside a repo the CLI created. If you have created project files before running \`mvpb next --json\`, say so and stop.
1. The only source of truth for what to do next is the output of \`mvpb next --json\`. Run it first and again after every step. Never invent a step, a command or a folder layout of your own.
2. Do exactly one step, then run \`mvpb done <step>\`. Say a step succeeded only if \`mvpb done\` printed OK. If it prints errors, fix those errors and run it again.
3. When a file has a schema (product-spec, plan), do not guess its shape: run \`mvpb schema <name> --example\`, copy it and change the values.
4. Create and edit files with your file tools (create file, edit file). Never write a file with a terminal command (no >, >>, echo, Set-Content or Out-File): on Windows that saves UTF-16 and breaks quotes. Every terminal command also needs the user's approval, so a shell write is always wrong. If a file tool call fails, retry the same tool with simpler arguments (one file, plain text). If it still fails, stop and tell the user. Never fall back to the terminal to write a file.
5. Use only the tools you were given. There is no "skill" to read: the role file named by \`mvpb next --json\` is a normal file in .agents/mvpb/roles/.
5a. In the setup step, ask the user each question from \`mvpb setup next --json\` (repo names, frontend, backend, database, cloud, scale). Write ONE question per chat message: the prompt, then every option as a numbered list (mark the default and any option with a disabledReason as unavailable). Then end your message and wait for the user to reply. Record only what the user answered with \`mvpb setup answer <key> <value>\`. Never pick an option yourself, never use the default unless the user says so, never run \`mvpb setup defaults\` unless the user says to accept the defaults, and never invent values. Before \`mvpb setup apply\` (it creates the GitHub repos), show the user a summary of their answers and wait for a yes.
6. Do not ask the user for things that are in the requirement. Do not repeat a command that already succeeded.
7. Never edit .mvpb/, never run \`git push\`, never ask for tokens.
8. If \`mvpb\` itself fails (command not found, a crash, an error you cannot fix by following these rules), stop. Show the user the exact error and ask them to fix it. Do not build the product yourself, do not write source code (never write any file that \`mvpb next --json\` did not list under "outputs"), and do not try other tools to get around it.
`;

const CONTINUE: AgentSpec = {
  id: "continue",
  label: "Continue",
  rolesDir: SHARED_DIR,
  subagents: false,
  command: (n) => `/mvpb-${n}`,
  openHint:
    "Open this folder in VS Code, open the Continue chat in Agent mode, then run /mvpb-start <prompt or @file>.\n" +
    "To stop the repeated Accept prompts: in Continue's tools menu set the file tools (create, edit, read) to Automatic. Leave the terminal tool on Ask First.",
  render() {
    const cmd = this.command;
    // .continue/prompts/<name>.md with `invokable: true` are slash commands; text typed after the command is appended.
    const prompts = commandSet(SHARED_DIR, cmd).map((c) => ({
      path: `.continue/prompts/mvpb-${c.name}.md`,
      content: `---
name: mvpb-${c.name}
description: ${c.description}
invokable: true
---

${c.body("the text the user typed after the command")}
`,
    }));
    const shared = sharedFiles(SHARED_DIR, cmd);
    const agentsMd = shared.find((f) => f.path === "AGENTS.md")!;
    // Continue loads .continue/rules/*.md into every Agent-mode request.
    const rule = { path: ".continue/rules/mvpb.md", content: `---\nname: MVP Builder\nalwaysApply: true\n---\n\n${agentsMd.content}` };
    const small = { path: ".continue/rules/mvpb-local-model.md", content: LOCAL_MODEL_RULES };
    return [...shared, ...prompts, rule, small];
  },
};

const CREWAI: AgentSpec = {
  id: "crewai",
  label: "CrewAI",
  rolesDir: SHARED_DIR,
  subagents: false,
  // CrewAI has no chat commands: it is driven by the autopilot, one fresh crew per step.
  command: () => "mvpb run --agent crewai",
  openHint:
    "Install CrewAI (pip install -r .crewai/requirements.txt), set MVPB_CREW_MODEL and that provider's API key, then run: mvpb run --agent crewai --requirement \"<prompt or @file>\".",
  render() {
    return [
      ...sharedFiles(SHARED_DIR, this.command),
      { path: `${CREW_DIR}/mvpb_crew.py`, content: CREW_SCRIPT },
      { path: `${CREW_DIR}/requirements.txt`, content: CREW_REQUIREMENTS },
    ];
  },
};

const CLAUDE: AgentSpec = {
  id: "claude",
  label: "Claude Code",
  rolesDir: CLAUDE_DIR,
  subagents: true,
  command: (n) => `/mvpb:${n}`,
  openHint: "Open this folder in Claude Code, trust it, then run /mvpb:start <prompt or @file>.",
  render: renderClaudeCode,
};

const SPECS: Record<AgentId, AgentSpec> = { claude: CLAUDE, codex: CODEX, gemini: GEMINI, cursor: CURSOR, copilot: COPILOT, continue: CONTINUE, crewai: CREWAI };

/**
 * Everything at once: the files of every agent side by side, so the user runs `mvpb init` once and then
 * types the start command in whichever agent they open the folder with. The role folders differ
 * (.claude/skills/mvpb for Claude Code, .agents/mvpb for the rest), so they coexist. The one file that
 * would collide is AGENTS.md: the shared version wins, and CLAUDE.md imports it as usual.
 */
const ALL: AgentSpec = {
  id: "all",
  label: "every supported agent",
  rolesDir: SHARED_DIR,
  subagents: false,
  command: (n) => `/mvpb-${n}`,
  openHint:
    "Open this folder in your coding agent, then run its start command with your prompt or @file:\n" +
    "  Claude Code, Gemini CLI: /mvpb:start    Codex: $mvpb-start    Cursor, GitHub Copilot, Continue: /mvpb-start\n" +
    "  CrewAI (no chat): mvpb run --agent crewai --requirement \"<prompt or @file>\"\n" +
    "The model is whatever your agent is set to use.",
  render() {
    const claude = CLAUDE.render();
    const others = (["codex", "gemini", "cursor", "copilot", "continue", "crewai"] as const).flatMap((id) => SPECS[id].render());
    const byPath = new Map<string, GeneratedFile>();
    // AGENTS.md: the shared text wins (it points at .agents/mvpb, which is written too); CLAUDE.md keeps importing it.
    for (const f of [...claude, ...others]) if (!byPath.has(f.path) || f.path === "AGENTS.md") byPath.set(f.path, f);
    return [...byPath.values()];
  },
};

export const INIT_TARGETS = ["all", ...AGENT_IDS] as const;

export function isAgentId(s: string): s is AgentId {
  return (AGENT_IDS as readonly string[]).includes(s);
}

export function agentSpec(id: string): AgentSpec {
  if (id === "all") return ALL;
  if (!isAgentId(id)) throw new Error(`Unknown agent "${id}". Choose one of: ${INIT_TARGETS.join(", ")}.`);
  return SPECS[id];
}
