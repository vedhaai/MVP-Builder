import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { ActionEntry } from "./schemas.js";
import { actionsPath } from "./state.js";

export const actionKey = (buildId: string, storyId: string, action: string) =>
  `${buildId}:${storyId}:${action}`;

/** Append-only idempotency log. Look up before acting, append the result ID after. */
export class ActionLog {
  readonly path: string;
  constructor(root: string) {
    this.path = actionsPath(root);
  }

  /** Returns entries plus whether a torn (partially written) last line was found. */
  read(): { entries: ActionEntry[]; torn: boolean } {
    if (!existsSync(this.path)) return { entries: [], torn: false };
    const lines = readFileSync(this.path, "utf8")
      .split("\n")
      .filter((l) => l.trim() !== "");
    const entries: ActionEntry[] = [];
    let torn = false;
    lines.forEach((line, i) => {
      try {
        entries.push(ActionEntry.parse(JSON.parse(line)));
      } catch {
        if (i === lines.length - 1) torn = true;
        else throw new Error(`Corrupt action log line ${i + 1}`);
      }
    });
    return { entries, torn };
  }

  get(key: string): string | undefined {
    return this.read().entries.find((e) => e.key === key)?.resultId;
  }

  record(key: string, resultId: string): void {
    mkdirSync(dirname(this.path), { recursive: true });
    const entry: ActionEntry = { key, resultId, at: new Date().toISOString() };
    appendFileSync(this.path, JSON.stringify(entry) + "\n");
  }

  /** Run `fn` at most once per key; later calls return the recorded result ID. */
  async once(key: string, fn: () => Promise<string>): Promise<string> {
    const existing = this.get(key);
    if (existing !== undefined) return existing;
    const result = await fn();
    this.record(key, result);
    return result;
  }

  /** Drop a torn trailing line (crash mid-append). */
  repair(): boolean {
    const { entries, torn } = this.read();
    if (!torn) return false;
    writeFileSync(this.path, entries.map((e) => JSON.stringify(e)).join("\n") + "\n");
    return true;
  }
}
