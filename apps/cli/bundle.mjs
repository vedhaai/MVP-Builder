import { build } from "esbuild";
import { cpSync, rmSync, mkdirSync } from "node:fs";

rmSync("bundle", { recursive: true, force: true });
mkdirSync("bundle", { recursive: true });
await build({
  entryPoints: ["src/index.ts"],
  outfile: "bundle/index.js",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  external: ["@napi-rs/keyring", "@azure/msal-node", "octokit", "zod", "commander"],
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});
// the template files are read from disk at run time
for (const stack of ["react-node-postgres", "react-django-postgres"]) {
  cpSync(`../../packages/templates/${stack}`, `bundle/templates/${stack}`, { recursive: true });
}
console.log("bundled");
