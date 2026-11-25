import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/** Relative paths (forward slashes) of every file under a directory, recursively; [] if it does not exist. */
export function listFilesUnder(dir: string, prefix = ""): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const abs = join(dir, name);
    const rel = prefix ? `${prefix}/${name}` : name;
    return statSync(abs).isDirectory() ? listFilesUnder(abs, rel) : [rel];
  });
}
