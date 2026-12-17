import { CLI_STEP_INSTRUCTIONS, COMMON_RULES, DESIGN_CRAFT, DESIGN_INSPIRATION, ROLE_INSTRUCTIONS, ROLE_NAMES, UI_DESIGN_SKILLS, WORKSPACE_AGENTS_MD } from "@mvpb/roles";

/** Re-exported so the CLI can render the same roles for other coding agents. */
export { CLI_STEP_INSTRUCTIONS, COMMON_RULES, DESIGN_CRAFT, DESIGN_INSPIRATION, ROLE_INSTRUCTIONS, ROLE_NAMES, UI_DESIGN_SKILLS, WORKSPACE_AGENTS_MD };

export interface GeneratedFile {
  /** Workspace-relative, forward slashes. */
  path: string;
  content: string;
}

/**
 * Slash commands are project commands in .claude/commands/mvpb/<name>.md: a subfolder
 * namespaces them, so they appear as /mvpb:start, /mvpb:continue and so on. (A plugin folder
 * inside .claude/skills is NOT loaded by Claude Code, which is what the first version did.)
 * Role files live in .claude/skills/mvpb/roles/ (plain files the commands tell the agent to read).
 */
export const PLUGIN_DIR = ".claude/skills/mvpb";

const LOOP = `Core loop. You are the orchestrator: keep this session small by doing the heavy work in fresh subagents, and carry on by yourself until something is genuinely the user's.
1. Run \`mvpb next --json\`. If it reports \`verify-failed\`, show the issues and stop.
2. For a step you do yourself (interviewer, CLI steps), read the role file named in the result: ${PLUGIN_DIR}/roles/<role>.md (or roles/cli.md) and write exactly the output files listed. Do NOT read the role file of a subagent role: the subagent already carries it, and reading it here only spends tokens. Heavy roles run in a fresh subagent (clean context), never in this session:
   - \`reviewer\` -> the \`mvpb-reviewer\` subagent. Tell it the checkpoint and which files to read (the original requirement.md first). It returns the review JSON; you save it to the output file unchanged.
   - \`coder\` (a story) -> the \`mvpb-coder\` subagent, naming the story ID. It builds that one story, commits and runs \`mvpb done <story-id>\`.
   - \`designer\` -> \`mvpb-designer\`; \`story-planner\` -> \`mvpb-story-planner\`; \`tester\` -> \`mvpb-tester\`. Name the step and the output folder from \`mvpb next --json\`.
   Each returns a short summary (done, WAITING and for what, or blocked and why). Act on the summary; do not read the code, diffs or design files yourself. The interviewer role (intake, plan) stays in this session because it talks to the user. If subagents are unavailable, do the step here.
3. Run \`mvpb done <step>\` yourself only for steps you did yourself (a subagent has already run it for its own step). If it fails, fix what it reports and retry.
4. Repeat without waiting for the user, through stories, waves and reviews. Every story, wave review and phase starts in a fresh subagent context, so there is nothing to clear or restart. If a subagent reports test-integrity flags, send them to \`mvpb-reviewer\` (subagents cannot call each other), save its JSON where the CLI says, then run \`mvpb done <story-id>\` yourself.
   If a step reports WAITING for CI or the required check, wait about a minute with a short Bash sleep, then run \`mvpb next --json\` again; if it says a story is awaiting merge, run \`mvpb done <story-id>\` yourself. Do not ask the user, and stop only after about 30 minutes of waiting.
   Stop only when the step's role is \`user\` (approvals, setup questions), when the result is \`paused\`, a story is blocked after 5 failed attempts, or the build is \`complete\`. Then tell the user exactly what they need to do.
   When the build is \`complete\`, \`mvpb next\` (without --json) prints the closing message: the project is done, how to start the server and check it, and a thank-you from MVP Builder. Show it to the user exactly as printed, and add nothing that contradicts it.

Never push code yourself (use \`mvpb push\`), never edit .mvpb/, never ask for tokens.`;

function skill(name: string, description: string, body: string, argumentHint?: string): GeneratedFile {
  const fm = [
    "---",
    `description: ${description}`,
    // Commands are user-typed only; Claude must not trigger them on its own.
    "disable-model-invocation: true",
    ...(argumentHint ? [`argument-hint: ${argumentHint}`] : []),
    "---",
    "",
  ].join("\n");
  return { path: `.claude/commands/mvpb/${name}.md`, content: fm + body.trim() + "\n" };
}

/** What /mvpb:start does before the build: review the folder, ask the user, then take the requirement. */
export const startBody = (args: string): string => `The user typed: ${args}

First, review the folder. Run \`mvpb scan --json\` and follow the case it reports. Ask the user in plain words, one question at a time, and wait for each answer:
- kind "empty": a new project. If the user typed a requirement, use it. If not, ask what they want to build, then go on.
- kind "code": existing code is here. Read enough of it (manifests, README, folder layout, recent git log) to give the user a short current state: what the project is, the stack, what looks done and what looks missing. Ask: "Do you want to continue this project?" If yes: (1) tell the user the state as a short list: done, partial, missing, and whether it builds and passes its tests if you could tell; (2) ask what they want next (use the typed text if there is one); (3) run \`mvpb adopt <folder>\` for the folder(s) that hold the code (\`mvpb adopt .\` when the code is in this folder itself), which makes setup import the code into the new repos instead of starting empty; (4) the build then goes on exactly as for a new project (plan, approval, setup, design, approval, stories), but the interviewer writes baseline.md first and every later step builds on the existing code instead of replacing it. Never re-scaffold. If no, say that the existing code will stay untouched in its own folder, and ask for the new requirement.
- "other" files listed (not code): read each one first (a document, notes, a spec, a design, data), tell the user in a line what it is, and ask what to do with it: (1) use it: it is the requirement or reference material for the project, (2) keep it untouched and build alongside, or (3) remove it and start clean. Only a clear answer counts.
  - If the user says to use it, continue with it, or build from it: that file IS the requirement. Read it completely and carefully, do not summarize it away, and base the whole build on it (with anything else the user typed added to it). Quote what it asks for in requirement.md, say in requirement.md which file it came from, and do not ignore it or start a different project. Leave the file where it is.
  - Never delete anything without a clear yes: name each file you would remove, never touch .git or anything that looks like a secret, and remove only the files the user agreed to.
- kind "files" only: the same file question, then ask for the requirement only if the files do not give one.
Do not start the build until the folder question is settled and you have a requirement.

If the requirement starts with @, it is a file path: read that file as the requirement.
Then begin the build.`;

const SKILLS: GeneratedFile[] = [
  skill(
    "start",
    "Start an MVP build from a prompt or a requirement document",
    `${startBody("$ARGUMENTS")}

${LOOP}`,
    "<prompt or @file>",
  ),
  skill(
    "approve",
    "Approve the current plan or design",
`Approval is given by the user, not by you. Run \`mvpb next --json\` and look at the step.
- If it is \`approve\` or \`design-approve\`: summarize what is about to be approved, then tell the user to run \`mvpb approve\` in their own terminal (it needs an interactive terminal, and you cannot run it for them). Do not try to work around this. After they have approved, they run /mvpb:continue.
- Otherwise tell the user there is nothing to approve right now, and show \`mvpb status\`.`,
  ),
  skill(
    "continue",
    "Resume the build in a new session",
    `Resume after a closed session or a limit. \`mvpb next\` verifies the workspace first (branches, board items, PRs, tokens, checks).

${LOOP}`,
  ),
  skill(
    "autopilot",
    "Run the whole build unattended: you only approve the plan and the design",
    `Start or resume autopilot. Autopilot is the \`mvpb run\` command: it drives the whole build by itself, every step in a fresh headless Claude Code session. The user is only asked for two things: the plan approval and the design approval. Setup questions use their defaults, CI is waited for, and a usage limit is waited out and resumed automatically.

The user typed: $ARGUMENTS

1. Work out the requirement. If the text starts with @, it is a file path: pass it on as it is (\`--requirement @file\`). If there is text, it is the requirement. If there is none, this is a resume: do not pass --requirement.
2. Build the command: \`mvpb run --claude-login --accept-setup-defaults --wait-for-approval\` plus \`--requirement "<text>"\` when there is one. \`--claude-login\` uses the user's own Claude Code login, the same one this chat uses (no separate terminal login, and \`claude\` does not need to be on PATH: autopilot finds the copy that came with this editor extension); leave it out only if the user's text says to use their API key (then ANTHROPIC_API_KEY must be set; never print or ask for the key). Pass through any other option the user named (for example \`--max-budget-usd\`, \`--max-iterations\`). Leave out \`--accept-setup-defaults\` only if the user's text says they want to answer the setup questions themselves.
3. Run it in the BACKGROUND with the Bash tool (run_in_background: true). It takes hours, so never run it in the foreground and never wrap it in a loop of your own. Do not start a second \`mvpb run\`, and do not do the build steps yourself while it runs.
4. Tell the user, in a few lines: it is running; it will ask for exactly two approvals, the plan and then the design; when it prints "APPROVAL NEEDED" they run \`mvpb approve\` in their own terminal (it needs an interactive terminal; you cannot do it for them); the run waits and carries on by itself once they have; every step is a fresh session, and a usage limit is waited out and resumed without them. Before anything else the run checks git and the GitHub sign-in once; if the output shows "Open https://github.com/login/device and enter the code", tell the user that code and link right away: it is the one-time permission, asked at the start so nothing asks again later.
5. If the Monitor tool is available, watch the run's output for lines containing "APPROVAL NEEDED" and tell the user right away which approval is waiting: summarize the plan (product spec and plan files) or the design and the plan-review findings, in a few lines, so they can decide. Otherwise do not poll: tell the user to run \`mvpb status\` to see where it is. Keep your own use of the session small.
6. When the run ends, read its output and tell the user in a few lines what happened:
   - Complete: show the closing message exactly as printed.
   - Stopped on an approval wait that timed out, a blocked story, a limit that never reset, or an error: show the reason and the command that fixes it (for example \`mvpb unblock <story> --note "..."\`), then say to type /mvpb:autopilot again.

Rules while it runs and when it stops:
- Before you start it, if the requirement does not name the technology, say in one line that setup will use React, Node/Express and PostgreSQL by default. If it describes a brochure or marketing site with no accounts, saving or admin, ask the user once whether to add "static site, React only, no backend, no database" to the requirement (offer it as a choice; never change their words without their yes).
- If the run stops with a failure, show the reason (it includes what \`mvpb done\` reported and the agent's last message) and the command that fixes it, then stop. Do not start a new workspace or a new build, do not change the requirement, do not do the build steps or edit its files yourself, and do not restart it more than once without telling the user what you saw. Once is fine when the reason says it is safe to try again (a usage limit, an outage).

Never push code yourself (use \`mvpb push\`), never edit .mvpb/, never ask for tokens.`,
    "[requirement or @file] [options]",
  ),
  skill(
    "status",
    "Show build progress",
    "Run `mvpb status` and summarize: progress %, current step and story, blocked stories, pause reason.",
  ),
  skill(
    "review",
    "Run the reviewer in a fresh context",
    `Act only as the reviewer, with a clean context. Read ${PLUGIN_DIR}/roles/reviewer.md. Run \`mvpb next --json\` to get the checkpoint and its output file. You are read-only: do not modify code.`,
  ),
];

const REVIEWER_AGENT: GeneratedFile = {
  path: ".claude/agents/mvpb-reviewer.md",
  content: `---
name: mvpb-reviewer
description: MVP Builder reviewer. Use at plan, wave and final review checkpoints. Read-only, fresh context.
tools: Read, Glob, Grep
---
${ROLE_INSTRUCTIONS.reviewer}

You start with no memory of how the work was built. The delegating message names the checkpoint and the files to read. Return the review JSON as your final message; the caller writes it to the output file.
`,
};

/** Heavy roles run in subagents: each call starts with a clean context and only a short summary comes back. */
function subagent(name: string, role: keyof typeof ROLE_INSTRUCTIONS, description: string, task: string): GeneratedFile {
  return {
    path: `.claude/agents/${name}.md`,
    content: `---
name: ${name}
description: ${description}
---
${ROLE_INSTRUCTIONS[role]}

${COMMON_RULES}

You are a subagent with a clean context: you know nothing about earlier work except what is in the repo, the specs and the files the CLI names. ${task}
You cannot start other subagents. If \`mvpb done\` reports test-integrity flags that need a review, do not try to review them yourself: stop and report the flags file path and the review file the CLI asked for.
Your final message is a short summary for the caller and nothing else: the step or story ID, the outcome (done / WAITING for CI or a review / blocked and why), and for anything not finished, the exact reason and next command. Do not paste code, diffs or file contents.
`,
  };
}

const SUBAGENTS: GeneratedFile[] = [
  subagent("mvpb-coder", "coder", "MVP Builder coder. Builds exactly one story per call, in a fresh context. Use for every story in the build step.", "The delegating message names the story ID. Build that one story and stop."),
  subagent("mvpb-designer", "designer", "MVP Builder designer. Writes the design files for the design step, in a fresh context.", "The delegating message names the step and the output folder. Write the design files and run \`mvpb done design\`."),
  subagent("mvpb-story-planner", "story-planner", "MVP Builder story planner. Splits the approved plan into stories, in a fresh context.", "The delegating message names the step. Write stories.json and run \`mvpb done stories\`."),
  subagent("mvpb-tester", "tester", "MVP Builder tester. Writes the end-to-end tests for final testing, in a fresh context.", "The delegating message names the step. Do the final-testing work for your role and run the command the CLI names."),
];

export function renderClaudeCode(): GeneratedFile[] {
  return [
    ...SKILLS,
    ...ROLE_NAMES.map((r) => ({
      path: `${PLUGIN_DIR}/roles/${r}.md`,
      content: `${ROLE_INSTRUCTIONS[r]}\n\n${COMMON_RULES}\n`,
    })),
    { path: `${PLUGIN_DIR}/roles/cli.md`, content: `${CLI_STEP_INSTRUCTIONS}

${COMMON_RULES}
` },
    { path: `${PLUGIN_DIR}/design-inspiration.md`, content: DESIGN_INSPIRATION },
    { path: `${PLUGIN_DIR}/design-craft.md`, content: DESIGN_CRAFT },
    { path: `${PLUGIN_DIR}/design-skills.md`, content: UI_DESIGN_SKILLS },
    REVIEWER_AGENT,
    ...SUBAGENTS,
    { path: "AGENTS.md", content: WORKSPACE_AGENTS_MD },
    { path: "CLAUDE.md", content: "@AGENTS.md\n" },
  ];
}
