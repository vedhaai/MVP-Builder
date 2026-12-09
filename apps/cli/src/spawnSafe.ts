/**
 * Starting an agent CLI without handing text we did not write to a shell.
 *
 * `spawn(cmd, args, { shell: true })` on Windows glues the arguments into one string for cmd.exe, so a
 * prompt containing `"`, `&`, `|` or `%VAR%` can run other commands. This never does that:
 *  - a real program (.exe, or any non-Windows command) is started directly, with no shell, so the
 *    arguments (the prompt included) are passed as they are;
 *  - an npm shim (.cmd/.bat) can only be started through cmd.exe, so the prompt goes in on stdin and
 *    every argument left is checked against a strict allow-list and quoted. Anything else is refused.
 */
import { spawn, type ChildProcess } from "node:child_process";
import type { Readable } from "node:stream";
import { existsSync, statSync } from "node:fs";
import { delimiter, extname, isAbsolute, join } from "node:path";

export interface Launch {
  /** What to start: a full path when it was found on PATH, else the name as given. */
  file: string;
  /** True for a .cmd/.bat shim: it needs cmd.exe, so the prompt must travel on stdin. */
  batch: boolean;
}

const BATCH_EXT = new Set([".cmd", ".bat"]);

/** Characters cmd.exe treats as syntax even inside double quotes (or that cannot be quoted at all). */
const UNSAFE_FOR_CMD = /["%^&|<>!`\r\n\0]/;

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

export function findOnPath(command: string, env: NodeJS.ProcessEnv): string | undefined {
  const exts = (env["PATHEXT"] ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean);
  const hasExt = extname(command) !== "";
  const dirs = isAbsolute(command) || /[\\/]/.test(command) ? [""] : (env["PATH"] ?? env["Path"] ?? "").split(delimiter).filter(Boolean);
  for (const dir of dirs) {
    const base = dir ? join(dir, command) : command;
    for (const candidate of hasExt ? [base] : exts.map((e) => base + e.toLowerCase())) {
      if (existsSync(candidate) && isFile(candidate)) return candidate;
    }
  }
  return undefined;
}

/** Decides how `command` has to be started. Only Windows ever needs the batch route. */
export function resolveLaunch(command: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Launch {
  if (platform !== "win32") return { file: command, batch: false };
  const found = findOnPath(command, env);
  const file = found ?? command;
  return { file, batch: BATCH_EXT.has(extname(file).toLowerCase()) };
}

/** Quotes one argument for cmd.exe, or throws if it holds anything that could be read as syntax. */
export function quoteForCmd(arg: string): string {
  if (UNSAFE_FOR_CMD.test(arg)) throw new Error(`refusing to pass an argument to cmd.exe that holds shell characters: ${JSON.stringify(arg.slice(0, 60))}`);
  return `"${arg}"`;
}

export interface LaunchOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Text for the child's stdin (the prompt, on the batch route). Without it stdin is closed. */
  stdin?: string;
}

/** Starts the program. Throws, before anything runs, if a batch shim was given an unsafe argument. */
export function launch(l: Launch, args: string[], o: LaunchOptions): ChildProcess & { stdout: Readable; stderr: Readable } {
  const stdio: ["pipe" | "ignore", "pipe", "pipe"] = [o.stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"];
  if (l.batch && o.stdin === undefined) throw new Error("a .cmd/.bat agent must be given its prompt on stdin");
  const child = l.batch
    ? spawn(quoteForCmd(l.file), args.map(quoteForCmd), { cwd: o.cwd, env: o.env, shell: true, stdio })
    : spawn(l.file, args, { cwd: o.cwd, env: o.env, shell: false, stdio });
  if (o.stdin !== undefined && child.stdin) {
    child.stdin.on("error", () => undefined); // the child may exit before it reads everything
    child.stdin.end(o.stdin);
  }
  return child as ChildProcess & { stdout: Readable; stderr: Readable };
}
