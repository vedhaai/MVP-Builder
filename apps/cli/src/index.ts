#!/usr/bin/env node
import { buildProgram } from "./program.js";

try {
  await buildProgram().parseAsync(process.argv);
} catch (err) {
  const e = err as { code?: string; exitCode?: number; message: string };
  if (e.code?.startsWith("commander.")) {
    process.exitCode = e.exitCode ?? 1;
  } else {
    console.error(`mvpb: ${e.message}`);
    process.exitCode = 1;
  }
}
