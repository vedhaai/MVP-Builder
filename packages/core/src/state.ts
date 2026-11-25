import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { State, type StepName } from "./schemas.js";

export const MVPB_DIR = ".mvpb";
export const statePath = (root: string) => join(root, MVPB_DIR, "state.json");
export const actionsPath = (root: string) => join(root, MVPB_DIR, "actions.jsonl");

export function newState(buildId: string, step: StepName = "intake"): State {
  return State.parse({ version: 1, buildId, step });
}

/** Atomic write: temp file in the same directory, fsync, rename over the target. */
export function saveState(root: string, state: State): void {
  const target = statePath(root);
  mkdirSync(dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.tmp`;
  const fd = openSync(tmp, "w");
  try {
    writeSync(fd, JSON.stringify(State.parse(state), null, 2));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, target);
}

export function stateExists(root: string): boolean {
  return existsSync(statePath(root));
}

export function loadState(root: string): State {
  return State.parse(JSON.parse(readFileSync(statePath(root), "utf8")));
}
