// Copies the repository README into the CLI package, so the npm page and the GitHub page never drift.
// Runs automatically before packing (see apps/cli/package.json "prepack"). Images in the README use
// absolute URLs because npm cannot resolve relative paths.
import { copyFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const from = join(root, "README.md");
const to = join(root, "apps", "cli", "README.md");
if (!existsSync(from)) throw new Error(`README.md not found at ${from}`);
copyFileSync(from, to);
console.log("Synced README.md into apps/cli/README.md");
