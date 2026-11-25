import { Command } from "commander";

export const VERSION = "0.0.0";

export function buildProgram(): Command {
  return new Command("mvpb")
    .description("MVP Builder: turn a requirement into a working MVP")
    .version(VERSION, "-v, --version");
}
