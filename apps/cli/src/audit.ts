import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { parseCompliance, type ProdProfile } from "@mvpb/core";
import type { GitRunner } from "./push.js";
import { SECRET_FILES, describeFindings, scanOutgoing } from "./secretScan.js";

export interface AuditCheck {
  id: string;
  group: "Secrets" | "Repo basics" | "Legal and privacy" | "People's data rights";
  label: string;
  /** "needed" is something a launch should not go without; "recommended" is good practice. */
  level: "needed" | "recommended";
  ok: boolean;
  /** What is wrong, when it is. Never a secret value. */
  detail?: string;
  /** What to do, in plain words. */
  fix: string;
}

export interface AuditInput {
  /** The repository folder to look at. */
  dir: string;
  profile: ProdProfile;
  staticSite: boolean;
  git: GitRunner;
}

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "target", "bin", "obj", ".venv", "__pycache__", "vendor", "coverage", "test-results", "playwright-report", ".mvpb-results", "openspec"]);
const SOURCE_EXT = /\.(ts|tsx|js|jsx|mjs|py|java|kt|cs|go|rb|php|rs|vue|svelte)$/i;

function walk(dir: string, root: string, out: string[], limit = 4000): string[] {
  if (out.length >= limit) return out;
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const abs = join(dir, name);
    let st;
    try {
      st = statSync(abs);
    } catch {
      continue;
    }
    if (st.isDirectory()) walk(abs, root, out, limit);
    else out.push(relative(root, abs).replace(/\\/g, "/"));
    if (out.length >= limit) break;
  }
  return out;
}

const has = (dir: string, p: string): boolean => existsSync(join(dir, p));
const read = (dir: string, p: string): string => {
  try {
    return readFileSync(join(dir, p), "utf8");
  } catch {
    return "";
  }
};

/** Measured by the CLI from the files and the git history, never reported by an agent. Pure apart from reading the folder. */
export async function auditRepo(i: AuditInput): Promise<AuditCheck[]> {
  const { dir, profile, staticSite } = i;
  const checks: AuditCheck[] = [];
  const add = (c: Omit<AuditCheck, "ok"> & { ok: boolean }) => checks.push(c);
  const compliance = parseCompliance(profile.compliance).values;
  const handlesPeople = compliance.length > 0;
  const rightsRules = compliance.filter((c) => ["gdpr", "dpdp", "ccpa", "lgpd", "coppa"].includes(c));

  // --- secrets
  const found = await scanOutgoing(i.git, dir, "HEAD", { all: true }).catch(() => undefined);
  add({ id: "secrets-history", group: "Secrets", label: "No keys or passwords in the code or its history", level: "needed", ok: found?.length === 0, ...(!found ? { detail: "the git history could not be read, so it was not checked" } : found.length ? { detail: describeFindings(found).split("\n").slice(1, 6).join("; ") } : {}), fix: "Remove them, read them from environment variables, and revoke any key that was real: a key in git history is public the moment the repo is." });
  const ignore = read(dir, ".gitignore");
  add({ id: "secrets-ignored", group: "Secrets", label: ".env files are ignored by git", level: "needed", ok: /^\.env\b/m.test(ignore), fix: "Add `.env` and `.env.*` (with `!.env.example`) to .gitignore." });
  const tracked = (await i.git(["ls-files"], { cwd: dir }).catch(() => ({ code: 1, stdout: "", stderr: "" }))).stdout.split(/\r?\n/).filter(Boolean);
  const trackedSecrets = tracked.filter((f) => SECRET_FILES.some((re) => re.test(f)));
  add({ id: "secrets-tracked", group: "Secrets", label: "No secret files are tracked by git", level: "needed", ok: trackedSecrets.length === 0, ...(trackedSecrets.length ? { detail: trackedSecrets.slice(0, 5).join(", ") } : {}), fix: "Run `git rm --cached <file>`, ignore it, and treat anything in it as exposed." });
  if (!staticSite) add({ id: "env-example", group: "Secrets", label: "A .env.example lists the settings the app needs (names only)", level: "recommended", ok: has(dir, ".env.example"), fix: "Add .env.example with every variable name and a harmless example value, so no one has to guess or ask for the real file." });

  // --- repo basics
  add({ id: "readme", group: "Repo basics", label: "README.md says what it is and how to run it", level: "needed", ok: has(dir, "README.md"), fix: "Add a README.md with what the product is and the commands to run and test it." });
  const workflows = has(dir, ".github/workflows") ? readdirSync(join(dir, ".github/workflows")).filter((f) => /\.ya?ml$/.test(f)) : [];
  add({ id: "ci", group: "Repo basics", label: "Every change is checked by CI", level: "needed", ok: workflows.length > 0, fix: "Add a GitHub Actions workflow in .github/workflows that runs install, lint, type check, tests and the dependency audit." });
  add({ id: "mvpb-json", group: "Repo basics", label: "mvpb.json names the checks that decide a story is done", level: "needed", ok: has(dir, "mvpb.json"), fix: "Run mvpb schema mvpb --example for the shape." });
  if (!staticSite) add({ id: "runbook", group: "Repo basics", label: "docs/runbook.md says how to deploy, roll back and respond", level: "needed", ok: has(dir, "docs/runbook.md"), fix: "Write the deploy, rollback and what-to-do-when-it-breaks steps in docs/runbook.md." });
  add({ id: "dependabot", group: "Repo basics", label: "Dependency updates are automatic (Dependabot)", level: "recommended", ok: has(dir, ".github/dependabot.yml") || has(dir, ".github/dependabot.yaml") || has(dir, "renovate.json"), fix: "Add .github/dependabot.yml so known-vulnerable packages get a pull request." });
  add({ id: "security-md", group: "Repo basics", label: "SECURITY.md says how to report a vulnerability", level: "recommended", ok: has(dir, "SECURITY.md") || has(dir, ".github/SECURITY.md"), fix: "Add SECURITY.md with an email address for security reports." });
  add({ id: "codeowners", group: "Repo basics", label: "CODEOWNERS names who reviews changes", level: "recommended", ok: has(dir, "CODEOWNERS") || has(dir, ".github/CODEOWNERS") || has(dir, "docs/CODEOWNERS"), fix: "Add .github/CODEOWNERS with the person or team that must review changes." });
  add({ id: "pr-template", group: "Repo basics", label: "Pull requests have a template", level: "recommended", ok: has(dir, ".github/pull_request_template.md") || has(dir, ".github/PULL_REQUEST_TEMPLATE.md"), fix: "Add .github/pull_request_template.md with what changed and how it was tested." });

  // --- legal and privacy, only where the profile says people's data is involved
  if (handlesPeople) {
    add({ id: "compliance-doc", group: "Legal and privacy", label: "docs/compliance.md says how each rule is met", level: "needed", ok: has(dir, "docs/compliance.md"), fix: "Write docs/compliance.md: one line per rule (" + compliance.join(", ") + "), what the code does, and the processors that hold users' data." });
    const files = walk(dir, dir, []);
    const privacy = files.find((f) => /privacy/i.test(f) && !/node_modules/.test(f));
    add({ id: "privacy-policy", group: "Legal and privacy", label: "A privacy policy exists", level: "needed", ok: Boolean(privacy), ...(privacy ? { detail: privacy } : {}), fix: "Add a privacy policy page (what you collect, why, who gets it, how to ask for it back). Have a lawyer read it: a generated one is a template." });
  }

  // --- data rights: a look for the code, not a proof that it works
  if (rightsRules.length > 0) {
    const files = walk(dir, dir, []).filter((f) => SOURCE_EXT.test(f) && !/(^|\/)(test|tests|__tests__|e2e)\//.test(f) && !/\.(test|spec)\./.test(f));
    const text = files.map((f) => read(dir, f)).join("\n");
    add({ id: "delete-account", group: "People's data rights", label: "Code for deleting an account and its data (looked for, not proven)", level: "needed", ok: /delete[-_ ]?(my[-_ ])?account|account[-_/ ]*(delet|eras)|deleteUser|erase[-_ ]?(my[-_ ])?data|right to (erasure|be forgotten)/i.test(text), fix: "Add a way for a user to delete their account and everything tied to it, with a tested job that removes it from the database, files and backups on a schedule." });
    add({ id: "export-data", group: "People's data rights", label: "Code for downloading a user's data (looked for, not proven)", level: "needed", ok: /export[-_ ]?(my[-_ ])?data|data[-_ ]?export|download[-_ ]?(my[-_ ])?data|exportUser|data portability/i.test(text), fix: "Add a way for a user to download everything you hold about them as JSON or CSV." });
  }
  return checks;
}

export function renderAudit(title: string, byRepo: { repo: string; checks: AuditCheck[] }[]): string {
  const lines = [`Audit: ${title}`, "This checks that things exist and that no secret leaked. It is not a security or legal certification.", ""];
  const todo: string[] = [];
  const all = byRepo.flatMap((r) => r.checks);
  for (const { repo, checks } of byRepo) {
    const prefix = byRepo.length > 1 ? `${repo}: ` : "";
    for (const group of [...new Set(checks.map((c) => c.group))]) {
      const list = checks.filter((c) => c.group === group);
      lines.push(`${prefix}${group}  ${list.filter((c) => c.ok).length}/${list.length}`);
      for (const c of list) {
        lines.push(`  ${c.ok ? "ok     " : c.level === "needed" ? "MISSING" : "missing"}  ${c.label}${c.ok || !c.detail ? "" : ` (${c.detail})`}`);
        if (!c.ok) todo.push(`[${c.level}] ${prefix}${c.label}: ${c.fix}`);
      }
      lines.push("");
    }
  }
  const part = (lv: AuditCheck["level"]) => `${all.filter((c) => c.level === lv && c.ok).length} of ${all.filter((c) => c.level === lv).length}`;
  lines.push(`Needed: ${part("needed")}.  Recommended: ${part("recommended")}.`);
  if (todo.length) lines.push("", "To do, most important first:", ...[...todo.filter((t) => t.startsWith("[needed]")), ...todo.filter((t) => t.startsWith("[recommended]"))].map((t, n) => `${n + 1}. ${t.replace(/^\[(needed|recommended)\] /, (_m, l: string) => (l === "needed" ? "" : "(nice to have) "))}`));
  else lines.push("", "Nothing is missing.");
  return lines.join("\n");
}
