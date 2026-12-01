import { techSummary, type Tech } from "./bootstrap.js";
import type { Layout } from "./index.js";

/** The commands a repo's mvpb.json declares. Any stack fills these in, so the guide fits any stack. */
export interface RepoCommands {
  dir: string;
  services?: string;
  install?: string;
  migrate?: string;
  lint?: string;
  typecheck?: string;
  unit?: string;
  e2e?: string;
  env?: Record<string, string>;
}

export interface GenericGuideOptions {
  tech: Tech;
  layout: Layout;
  title: string;
  repos: RepoCommands[];
}

const block = (lines: (string | undefined)[]): string[] => ["```", ...lines.filter((l): l is string => !!l), "```", ""];

/**
 * How to run and check the finished product, from what the repos themselves declare in mvpb.json.
 * It never assumes a package manager or a language. The exact "start the app" commands are in each
 * repo's README, which the scaffold story must write.
 */
export function genericRunGuide(o: GenericGuideOptions): string {
  const out = [`# Run ${o.title} locally`, "", "## Built with", "", ...techSummary(o.tech), "", "## Start it", ""];
  out.push("Each repo's README has the exact start commands (the first story writes them). The setup steps the project declares for its checks are:", "");
  for (const r of o.repos) {
    out.push(`### ${r.dir}`, "", ...block([
      `cd ${r.dir}`,
      r.services ? `${r.services}      # local services, for example the database` : undefined,
      r.install,
      r.migrate ? `${r.migrate}      # apply database migrations` : undefined,
    ]));
  }
  out.push("## Check it", "");
  for (const r of o.repos) {
    out.push(`### ${r.dir}`, "", ...block([
      `cd ${r.dir}`,
      r.lint,
      r.typecheck,
      r.unit,
      r.e2e ? `${r.e2e}      # browser tests` : undefined,
    ]));
  }
  const env = o.repos.flatMap((r) => Object.entries(r.env ?? {}).map(([k, v]) => `| \`${k}\` | ${r.dir} | \`${v}\` |`));
  if (env.length) out.push("## Settings", "", "| Variable | Used by | Value in checks |", "|---|---|---|", ...env, "", "Passwords in these files are development defaults for your own machine only.", "");
  return out.join("\n");
}

/** The closing message once everything is merged. */
export function genericFinishMessage(o: GenericGuideOptions & { repos: RepoCommands[]; report?: string; repoNames?: string[] }): string {
  const first = o.repos[0];
  return [
    "The project is done.",
    `${o.title} is built, tested and merged.${o.repoNames?.length ? ` Repositories: ${o.repoNames.join(", ")}.` : ""}`,
    "",
    "You can start it now and check it yourself:",
    ...(first ? [`  cd ${first.dir}`, ...(first.services ? [`  ${first.services}`] : []), ...(first.install ? [`  ${first.install}`] : []), ...(first.migrate ? [`  ${first.migrate}`] : [])] : []),
    "  then follow \"Run locally\" in the README",
    "",
    `The full run guide, test results and decisions are in ${o.report ?? "the handover report"}.`,
    "",
    "Thank you from MVP Builder.",
  ].join("\n");
}
