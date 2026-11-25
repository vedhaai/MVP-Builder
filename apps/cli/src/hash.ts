import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Hash files by path relative to a base folder, so moving drafts into openspec/ keeps approvals
 * valid. Line endings are normalized: git may rewrite them on checkout (CRLF on Windows), which
 * is not a content change.
 */
export function makeHasher(root: string): (paths: string[], base: string) => string {
  return (paths, base) => {
    const h = createHash("sha256");
    for (const p of [...paths].sort()) {
      h.update(p.startsWith(`${base}/`) ? p.slice(base.length + 1) : p)
        .update("|")
        .update(readFileSync(join(root, p), "utf8").replace(/\r\n/g, "\n"));
    }
    return h.digest("hex");
  };
}
