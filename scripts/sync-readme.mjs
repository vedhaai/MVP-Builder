// Prepares the CLI package's README and images before packing (see apps/cli/package.json "prepack").
//
//  1. Copies the repository README into apps/cli/README.md, so the npm page and the GitHub page never drift.
//  2. Copies docs/assets/*.png into apps/cli/assets/ so they ship inside the package.
//  3. Pins the image URLs in the npm copy to the version being published.
//
// Why the images ship in the package: npm renders the README anonymously and only loads images from
// public https URLs. A private GitHub repo (or one not yet pushed) cannot serve them, but the CDN
// (jsDelivr) serves any published package file, whatever the repo's visibility. The repository README
// uses the "latest" form of the same URL, so it works on GitHub too.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const readme = join(root, "README.md");
if (!existsSync(readme)) throw new Error(`README.md not found at ${readme}`);

const pkg = JSON.parse(readFileSync(join(root, "apps", "cli", "package.json"), "utf8"));
const assetsFrom = join(root, "docs", "assets");
const assetsTo = join(root, "apps", "cli", "assets");
mkdirSync(assetsTo, { recursive: true });
for (const file of readdirSync(assetsFrom).filter((f) => f.endsWith(".png"))) copyFileSync(join(assetsFrom, file), join(assetsTo, file));

const pinned = readFileSync(readme, "utf8").replaceAll(`${pkg.name}@latest/assets/`, `${pkg.name}@${pkg.version}/assets/`);
writeFileSync(join(root, "apps", "cli", "README.md"), pinned);
console.log(`Synced README.md and assets into apps/cli (images pinned to ${pkg.name}@${pkg.version})`);
