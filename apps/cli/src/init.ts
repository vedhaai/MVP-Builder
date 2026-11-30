import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { MVPB_DIR, newState, saveState, stateExists } from "@mvpb/core";
import { agentSpec } from "./agents.js";

export interface InitResult {
  root: string;
  created: boolean;
  files: string[];
  /** The agent the command files were written for. */
  agent: string;
  openHint: string;
}

/**
 * Create a workspace root (empty folder) and write the tool command files.
 * Re-running in an existing workspace only regenerates the command files.
 */
export function initWorkspace(dir: string, agent = "claude"): InitResult {
  const spec = agentSpec(agent);
  const root = resolve(dir);
  mkdirSync(root, { recursive: true });

  const existing = stateExists(root);
  if (!existing && readdirSync(root).length > 0) {
    const hasRepo = readdirSync(root, { withFileTypes: true }).some((e) => e.isDirectory() && existsSync(join(root, e.name, ".git")));
    throw new Error(
      hasRepo
        ? `${root} has repos but no .mvpb/ record. If this is an MVP Builder workspace, recover it with: mvpb verify --rebuild`
        : `${root} is not empty. Open an empty folder: every repo is cloned into its own subfolder of the workspace.`,
    );
  }
  if (!existing) {
    mkdirSync(join(root, MVPB_DIR), { recursive: true });
    saveState(root, newState(`b-${randomBytes(4).toString("hex")}`));
  }

  const files = spec.render();
  for (const f of files) {
    const target = join(root, f.path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, f.content);
  }
  return { root, created: !existing, files: files.map((f) => f.path), agent: spec.id, openHint: spec.openHint };
}

export const workspaceReady = (root: string) => existsSync(join(root, MVPB_DIR, "state.json"));
