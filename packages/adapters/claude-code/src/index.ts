import { CLI_STEP_INSTRUCTIONS, COMMON_RULES, ROLE_INSTRUCTIONS, ROLE_NAMES, WORKSPACE_AGENTS_MD } from "@mvpb/roles";

export interface GeneratedFile {
  /** Workspace-relative, forward slashes. */
  path: string;
  content: string;
}

/**
 * Claude Code only namespaces commands as /plugin:name for plugins, so commands are
 * written as a small plugin that loads from <workspace>/.claude/skills/mvpb/ after the
 * folder is trusted. Verified against code.claude.com/docs (skills, plugins/loading).
 */
export const PLUGIN_DIR = ".claude/skills/mvpb";

const LOOP = `Core loop:
1. Run \`mvpb next --json\`. If it reports \`verify-failed\`, show the issues and stop.
2. Read the role file named in the result: ${PLUGIN_DIR}/roles/<role>.md. Do the step as that role. Write exactly the output files listed.
   For the \`reviewer\` role, do NOT review in this session: delegate to the \`mvpb-reviewer\` subagent (it starts with a clean context), telling it the checkpoint and which files to read (the original requirement.md first). It returns the review JSON; you save it to the output file unchanged. If subagents are unavailable, tell the user to run /mvpb:review in a new session.
3. Run \`mvpb done <step>\` (for a story: \`mvpb done <story-id>\`). If it fails, fix what it reports and retry.
4. Repeat. Stop when the step's role is \`user\` (approvals, setup questions), when the result is \`paused\`, or when the build is \`complete\`. Tell the user what they need to do.

Never push code yourself (use \`mvpb push\`), never edit .mvpb/, never ask for tokens.`;

function skill(name: string, description: string, body: string, argumentHint?: string): GeneratedFile {
  const fm = [
    "---",
    `name: ${name}`,
    `description: ${description}`,
    // Commands are user-typed only; Claude must not trigger them on its own.
    "disable-model-invocation: true",
    ...(argumentHint ? [`argument-hint: ${argumentHint}`] : []),
    "---",
    "",
  ].join("\n");
  return { path: `${PLUGIN_DIR}/skills/${name}/SKILL.md`, content: fm + body.trim() + "\n" };
}

const SKILLS: GeneratedFile[] = [
  skill(
    "start",
    "Start an MVP build from a prompt or a requirement document",
    `The user's requirement: $ARGUMENTS

If the requirement starts with @, it is a file path: read that file as the requirement.
Begin the build now.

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

export function renderClaudeCode(): GeneratedFile[] {
  return [
    {
      path: `${PLUGIN_DIR}/.claude-plugin/plugin.json`,
      content:
        JSON.stringify(
          { name: "mvpb", description: "MVP Builder commands", version: "0.0.0" },
          null,
          2,
        ) + "\n",
    },
    ...SKILLS,
    ...ROLE_NAMES.map((r) => ({
      path: `${PLUGIN_DIR}/roles/${r}.md`,
      content: `${ROLE_INSTRUCTIONS[r]}\n\n${COMMON_RULES}\n`,
    })),
    { path: `${PLUGIN_DIR}/roles/cli.md`, content: `${CLI_STEP_INSTRUCTIONS}

${COMMON_RULES}
` },
    REVIEWER_AGENT,
    { path: "AGENTS.md", content: WORKSPACE_AGENTS_MD },
    { path: "CLAUDE.md", content: "@AGENTS.md\n" },
  ];
}
