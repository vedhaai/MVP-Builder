import type { Command } from "commander";
import type { CliContext } from "../program.js";
import type { Services } from "../services.js";
import type { Engine } from "@mvpb/core";

/** What a command group needs from buildProgram: the commander program, output, services and the engine. */
export interface CommandEnv {
  program: Command;
  ctx: CliContext;
  svc: () => Services;
  eng: () => Engine;
  tryBoardSync: () => Promise<void>;
  askOnTerminal: (prompt: string) => Promise<string | undefined>;
}

/** Print JSON when asked, otherwise the human text. */
export const print = (ctx: CliContext, json: boolean, value: unknown, text: string): void =>
  ctx.out(json ? JSON.stringify(value, null, 2) : text);
