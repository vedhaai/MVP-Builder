/**
 * CrewAI support. CrewAI is a Python framework, not an editor or terminal agent with slash commands, so
 * `mvpb init --agent crewai` writes a small runner (.crewai/mvpb_crew.py) next to the shared roles. The
 * runner builds a one-agent crew with a few confined tools (read, write, list, run an allowed command)
 * and gives it one prompt. `mvpb run --agent crewai` calls it once per step, each in a fresh process,
 * exactly like the other headless agents; the CLI stays the referee.
 */

export const CREW_DIR = ".crewai";

export const CREW_REQUIREMENTS = `crewai>=0.100
`;

/** Commands the crew's shell tool may start: the same families the other headless agents are allowed. */
export const CREW_ALLOWED_COMMANDS = [
  "mvpb", "git", "pnpm", "npm", "npx", "node", "yarn", "bun", "python", "python3", "pip", "pytest", "uv",
  "dotnet", "go", "cargo", "mvn", "gradle", "bundle", "rails", "composer", "php", "docker", "ls", "dir", "mkdir", "cat",
];

export const CREW_SCRIPT = `"""Runs ONE MVP Builder step with CrewAI. Written by \`mvpb init --agent crewai\`; safe to regenerate.

The prompt comes from the MVPB_CREW_PROMPT environment variable (or the command line). The model comes from
MVPB_CREW_MODEL (default gpt-4o) and its API key from the usual variable for that provider
(OPENAI_API_KEY, ANTHROPIC_API_KEY, GEMINI_API_KEY, ...). Exit code 0 means the crew finished.
"""
import os
import re
import shlex
import subprocess
import sys
from pathlib import Path

ROOT = Path.cwd().resolve()
ALLOWED = set(${JSON.stringify(CREW_ALLOWED_COMMANDS)})
FORBIDDEN = re.compile(r"[;&|><\`$]|\\n")
FORBIDDEN_GIT = {"push"}


def _inside(path: str) -> Path:
    target = (ROOT / path).resolve()
    if target != ROOT and ROOT not in target.parents:
        raise ValueError("path is outside the workspace: " + path)
    if ".mvpb" in target.relative_to(ROOT).parts:
        raise ValueError("never edit .mvpb/")
    return target


def check_command(command: str) -> list:
    """Split a command and refuse anything not on the allow list. Pure, so it can be tested."""
    if FORBIDDEN.search(command):
        raise ValueError("shell operators (; & | > < \`$) are not allowed; run one command at a time")
    parts = shlex.split(command, posix=(os.name != "nt"))
    if not parts or parts[0].lower() not in ALLOWED:
        raise ValueError("command not allowed: " + (parts[0] if parts else "(empty)"))
    if parts[0].lower() == "git" and len(parts) > 1 and parts[1] in FORBIDDEN_GIT:
        raise ValueError("never push yourself; use mvpb push")
    return parts


def build_tools():
    from crewai.tools import tool

    @tool("read_file")
    def read_file(path: str) -> str:
        """Read a text file in the workspace."""
        return _inside(path).read_text(encoding="utf-8")

    @tool("write_file")
    def write_file(path: str, content: str) -> str:
        """Create or overwrite a text file in the workspace (UTF-8). Parent folders are created."""
        target = _inside(path)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8", newline="\\n")
        return "wrote " + path

    @tool("list_directory")
    def list_directory(path: str = ".") -> str:
        """List the files and folders in a workspace folder."""
        return "\\n".join(sorted(p.name + ("/" if p.is_dir() else "") for p in _inside(path).iterdir()))

    @tool("run_command")
    def run_command(command: str) -> str:
        """Run one allowed command (mvpb, git, pnpm, npm, node, python, cargo, go, ...) in the workspace."""
        parts = check_command(command)
        done = subprocess.run(parts, cwd=ROOT, capture_output=True, text=True, timeout=1800, shell=(os.name == "nt"))
        return ("exit code " + str(done.returncode) + "\\n" + (done.stdout + done.stderr))[-8000:]

    return [read_file, write_file, list_directory, run_command]


def main() -> int:
    prompt = os.environ.get("MVPB_CREW_PROMPT") or " ".join(sys.argv[1:])
    if not prompt.strip():
        print("No prompt: set MVPB_CREW_PROMPT or pass it as an argument.", file=sys.stderr)
        return 2
    from crewai import Agent, Crew, LLM, Task

    agent = Agent(
        role="MVP Builder engineer",
        goal="Do exactly the one MVP Builder step you are given, following the role file it names.",
        backstory="You work inside an MVP Builder workspace. The mvpb CLI decides what is next and whether a step passed.",
        tools=build_tools(),
        llm=LLM(model=os.environ.get("MVPB_CREW_MODEL", "gpt-4o")),
        allow_delegation=False,
        max_iter=int(os.environ.get("MVPB_CREW_MAX_ITER", "60")),
        verbose=False,
    )
    task = Task(description=prompt, expected_output="A short report of what you did and what mvpb printed.", agent=agent)
    result = Crew(agents=[agent], tasks=[task], verbose=False).kickoff()
    print(str(result))
    return 0


if __name__ == "__main__":
    sys.exit(main())
`;
