// Prints the CHANGELOG.md section for a version, for the GitHub release notes.
//   node scripts/release-notes.mjs 0.11.0
// Fails when the version has no section or the section is empty, so a release cannot go out
// without its user-visible changes written down. Keep entries under "## Unreleased" while working,
// then rename that heading to the version when you bump apps/cli/package.json.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const version = (process.argv[2] ?? "").replace(/^v/, "");
if (!/^\d+\.\d+\.\d+/.test(version)) {
  console.error("Usage: node scripts/release-notes.mjs <version>");
  process.exit(2);
}
const file = join(dirname(fileURLToPath(import.meta.url)), "..", "CHANGELOG.md");
const lines = readFileSync(file, "utf8").split(/\r?\n/);
const start = lines.findIndex((l) => l.trim() === `## ${version}`);
if (start < 0) {
  console.error(`CHANGELOG.md has no "## ${version}" section. Rename "## Unreleased" to "## ${version}" (or add the section) before tagging.`);
  process.exit(1);
}
let end = lines.findIndex((l, i) => i > start && l.startsWith("## "));
if (end < 0) end = lines.length;
const body = lines.slice(start + 1, end).join("\n").trim();
if (!body) {
  console.error(`The "## ${version}" section in CHANGELOG.md is empty.`);
  process.exit(1);
}
console.log(body);
