/**
 * Setup questions (spec section 7). Pure: no network, no filesystem. The CLI gathers
 * `SetupFacts` (permission pre-checks) and records answers; this decides what to ask next,
 * what is offered, and what the default is.
 */

import { CATALOG, CUSTOM_TECH_RE, DEFAULT_TECH, NONE, OTHER, TECH_KEYS, isKnownTech, type DetectedTech, type TechKey } from "./tech.js";

export * from "./tech.js";
export * from "./extras.js";
export * from "./production.js";
import { PROD_DEFAULTS, PROD_KEYS, PROD_PROMPT, parseCompliance, prodOptions, resolveProduction, type ProdKey, type ProdProfile } from "./production.js";
import { EXTRAS, EXTRA_KEYS, extraLabel, extrasConflicts, parseExtras, type ExtraKey } from "./extras.js";

export type SetupKey = "platform" | "name" | "owner" | "repoMode" | "layout" | "existingRepos" | TechKey | ExtraKey | ProdKey | "board";
export type SetupAnswers = Partial<Record<SetupKey, string>>;
export type RepoRole = "main" | "spec" | "web" | "api";

export interface OwnerFact {
  login: string;
  type: "user" | "org";
  canCreateRepo: boolean;
  canCreateBoard: boolean;
}

export interface SetupFacts {
  productName: string;
  /** Technology the requirement names (see detectTech). Named technology is used without asking. */
  detected?: DetectedTech;
  /** Extra libraries the requirement names (see detectExtras); used without asking. */
  detectedExtras?: string[];
  /** Production answers the requirement names (see detectProduction); used without asking. */
  detectedProd?: Partial<ProdProfile>;
  signedIn: boolean;
  owners: OwnerFact[];
}

export interface Option {
  value: string;
  label: string;
  /** Present when the option cannot be chosen; says why. */
  disabledReason?: string;
}

export interface Question {
  key: SetupKey;
  prompt: string;
  options?: Option[];
  default: string;
  freeText?: boolean;
}

export type NextSetup =
  | { kind: "question"; question: Question }
  | { kind: "blocked"; reason: string; action: string }
  | { kind: "ready" };

export function slugify(s: string): string {
  const slug = s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 39)
    .replace(/-+$/g, "");
  return slug || "my-mvp";
}

export const NAME_RE = /^[a-z0-9][a-z0-9-]{0,38}$/;

export function repoRoles(layout: string): RepoRole[] {
  return layout === "separate" ? ["spec", "web", "api"] : ["main"];
}

/** Default repo names: <name> for a monorepo; <name>-spec, -web, -api when separate. */
export function repoNames(name: string, layout: string): Partial<Record<RepoRole, string>> {
  return layout === "separate"
    ? { spec: `${name}-spec`, web: `${name}-web`, api: `${name}-api` }
    : { main: name };
}

/** Where openspec/ lives, relative to the workspace root. */
export function openspecDirFor(name: string, layout: string): string {
  return layout === "separate" ? `${name}-spec/openspec` : `${name}/openspec`;
}

export function parseExistingRepos(text: string, layout: string): { repos?: Partial<Record<RepoRole, string>>; error?: string } {
  const roles = repoRoles(layout);
  const out: Partial<Record<RepoRole, string>> = {};
  for (const part of text.split(",").map((x) => x.trim()).filter(Boolean)) {
    const [role, name] = part.split("=").map((x) => x.trim());
    if (!role || !name || !roles.includes(role as RepoRole)) {
      return { error: `Use ${roles.map((r) => `${r}=<repo name>`).join(",")}` };
    }
    out[role as RepoRole] = name;
  }
  const missing = roles.filter((r) => !out[r]);
  return missing.length ? { error: `Missing: ${missing.join(", ")}. Use ${roles.map((r) => `${r}=<repo name>`).join(",")}` } : { repos: out };
}


const TECH_PROMPT: Record<TechKey, string> = {
  frontend: "Which frontend technology should the web app use?",
  backend: "Which backend technology should the API use?",
  database: "Which database should it use?",
};

/**
 * The technology in effect: what the user answered, else what their requirement names (used without
 * asking). No backend means no database. Anything still undefined is asked.
 */
const catOf = (value: string) => EXTRAS.find((e) => e.value === value)?.category;

/** What the requirement named for one category (for example the ORM), as catalog values. */
const namedFor = (key: ExtraKey, f: Pick<SetupFacts, "detectedExtras">): string[] => (f.detectedExtras ?? []).filter((v) => catOf(v) === key);

/**
 * The extras in effect: per category, what the user answered, else what the requirement names
 * (used without asking). Testing tools are only taken from the requirement.
 */
export function resolveExtras(a: SetupAnswers, f: Pick<SetupFacts, "detectedExtras">): string[] {
  const out: string[] = [];
  for (const key of EXTRA_KEYS) {
    const list = a[key] !== undefined ? parseExtras(a[key]!).extras : namedFor(key, f);
    for (const v of list) if (!out.includes(v)) out.push(v);
  }
  for (const v of f.detectedExtras ?? []) if (catOf(v) === "testing" && !out.includes(v)) out.push(v);
  return out;
}

const EXTRA_PROMPT: Record<ExtraKey, string> = {
  orm: "Which ORM or data-access library should the API use (for example Prisma)? Or none: use the framework's own.",
  ui: "Which UI component library should the web app use (for example MUI)? Or none: build the components from the design.",
  styling: "Which styling approach or CSS framework (for example Tailwind CSS)? Or none: plain CSS.",
  state: "Which state-management or data-fetching library (for example Redux Toolkit or TanStack Query)? Or none.",
  auth: "Which auth library or service (for example Passport or Auth0)? Or none: build email and password sign-in.",
};

/** Does this category apply? An ORM or auth needs a backend, and an ORM needs a database too. */
function extraApplies(key: ExtraKey, tech: DetectedTech): boolean {
  if (key === "orm") return tech.backend !== NONE && tech.database !== NONE;
  if (key === "auth") return tech.backend !== NONE;
  return true;
}

function extraQuestion(key: ExtraKey, tech: DetectedTech): Question {
  const fits = EXTRAS.filter((e) => e.category === key && extrasConflicts(tech, [e.value]).length === 0);
  const options: Option[] = [
    { value: NONE, label: "None" },
    ...fits.map((e) => ({ value: e.value, label: e.label })),
    { value: OTHER, label: "Something else: type the name (several can be separated by commas)" },
  ];
  return { key, prompt: EXTRA_PROMPT[key], default: NONE, options, freeText: true };
}

export function resolveTech(a: SetupAnswers, f: Pick<SetupFacts, "detected">): DetectedTech {
  const out: DetectedTech = {};
  for (const key of TECH_KEYS) {
    const named = f.detected?.[key];
    // a static site has no API, so it lives in one repo; with separate repos the user is asked
    const staticAsk = named === NONE && (key === "backend" || key === "database");
    const usable = named && !(staticAsk && a.layout === "separate") ? named : undefined;
    const v = a[key] ?? usable;
    if (v) out[key] = v;
  }
  // "no database" only stands with "no backend"; with an API the user is asked
  if (out.database === NONE && out.backend !== NONE && !a.database) delete out.database;
  if (out.backend === NONE) out.database = NONE;
  return out;
}

function techQuestion(key: TechKey, a: SetupAnswers, tech: DetectedTech): Question {
  const separate = a.layout === "separate";
  const noBackendReason = "A site with no backend has no API, so it lives in one repo: choose the monorepo layout";
  const noDbReason = "Needs a backend; choose one first";
  const options: Option[] = CATALOG[key].map((o) => ({
    value: o.value,
    label: o.label,
    ...(key === "backend" && o.value === NONE && separate ? { disabledReason: noBackendReason } : {}),
    ...(key === "database" && o.value === NONE && tech.backend === undefined ? { disabledReason: noDbReason } : {}),
  }));
  options.push({ value: OTHER, label: "Something else: type the name (for example Elixir Phoenix, or Cassandra)" });
  return { key, prompt: TECH_PROMPT[key], default: DEFAULT_TECH[key], options, freeText: true };
}

const ownerOf = (a: SetupAnswers, f: SetupFacts) => f.owners.find((o) => o.login === a.owner);

export function nextSetup(a: SetupAnswers, f: SetupFacts): NextSetup {
  if (!a.platform) {
    return {
      kind: "question",
      question: {
        key: "platform",
        prompt: "Where should the code and board live?",
        default: "github",
        options: [
          { value: "github", label: "GitHub" },
          { value: "azure-devops", label: "Azure DevOps", disabledReason: "Coming after the GitHub build loop is finished" },
        ],
      },
    };
  }
  if (!f.signedIn) {
    return { kind: "blocked", reason: "Not signed in to GitHub.", action: "Run `mvpb login github` in your terminal, then continue." };
  }
  if (!a.name) {
    return { kind: "question", question: { key: "name", prompt: "Product folder and repo name", default: slugify(f.productName), freeText: true } };
  }
  if (!a.owner) {
    const firstCan = f.owners.find((o) => o.canCreateRepo) ?? f.owners[0]!;
    return {
      kind: "question",
      question: {
        key: "owner",
        prompt: "Which account should own the repo(s)?",
        default: firstCan.login,
        options: f.owners.map((o) => ({
          value: o.login,
          label: `${o.login} (${o.type === "user" ? "personal" : "organization"})${o.canCreateRepo ? "" : " - cannot create repos"}`,
        })),
      },
    };
  }
  const owner = ownerOf(a, f);
  if (!a.repoMode) {
    const can = owner?.canCreateRepo ?? false;
    return {
      kind: "question",
      question: {
        key: "repoMode",
        prompt: "Create new repo(s), or use existing empty ones?",
        default: can ? "create-new" : "use-existing",
        options: [
          { value: "create-new", label: "Create new repo(s)", ...(can ? {} : { disabledReason: `You cannot create repos under ${a.owner}` }) },
          { value: "use-existing", label: "Use existing empty repo(s)" },
        ],
      },
    };
  }
  if (!a.layout) {
    return {
      kind: "question",
      question: {
        key: "layout",
        prompt: "One monorepo, or separate repos (-web, -api, plus -spec)?",
        default: "monorepo",
        options: [
          { value: "monorepo", label: "One monorepo (run with Turborepo)" },
          { value: "separate", label: "Separate repos: web, api and a spec repo" },
        ],
      },
    };
  }
  if (a.repoMode === "use-existing" && !a.existingRepos) {
    const names = repoNames(a.name, a.layout);
    return {
      kind: "question",
      question: {
        key: "existingRepos",
        prompt: `Which existing empty repo(s) under ${a.owner}?`,
        default: Object.entries(names).map(([r, n]) => `${r}=${n}`).join(","),
        freeText: true,
      },
    };
  }
  const tech = resolveTech(a, f);
  for (const key of TECH_KEYS) {
    if (tech[key]) continue;
    return { kind: "question", question: techQuestion(key, a, tech) };
  }
  // extra technology, one question per category; named in the requirement means used without asking
  for (const key of EXTRA_KEYS) {
    if (a[key] !== undefined || namedFor(key, f).length > 0 || !extraApplies(key, tech)) continue;
    return { kind: "question", question: extraQuestion(key, tech) };
  }
  // production profile; a static site has no users' data to isolate or protect, so only the cloud is asked
  const staticSite = tech.backend === NONE;
  const prod = resolveProduction(a, f.detectedProd);
  for (const key of PROD_KEYS) {
    if (prod[key] !== undefined) continue;
    if (staticSite && key !== "cloud") continue;
    return { kind: "question", question: { key, prompt: PROD_PROMPT[key], default: PROD_DEFAULTS[key], options: prodOptions(key), ...(key === "compliance" || key === "cloud" ? { freeText: true } : {}) } };
  }
  if (!a.board) {
    const can = owner?.canCreateBoard ?? false;
    return {
      kind: "question",
      question: {
        key: "board",
        prompt: "Create a GitHub Project as the board?",
        default: can ? "yes" : "no",
        options: [
          { value: "yes", label: "Yes", ...(can ? {} : { disabledReason: `Cannot create a project under ${a.owner}` }) },
          { value: "no", label: "No (stories stay as issues only)" },
        ],
      },
    };
  }
  return { kind: "ready" };
}

export function validateSetupAnswer(key: SetupKey, value: string, a: SetupAnswers, f: SetupFacts): string | undefined {
  const next = nextSetup({ ...a, [key]: undefined }, f);
  if (next.kind !== "question" || next.question.key !== key) {
    return next.kind === "question" ? `Not asking ${key} yet; the next question is ${next.question.key}` : `Not asking ${key} now`;
  }
  const q = next.question;
  if ((EXTRA_KEYS as readonly string[]).includes(key)) {
    if (value === OTHER) return "Type the name of the library itself, for example: Zod";
    const parsed = parseExtras(value);
    if (parsed.error) return parsed.error;
    const wrong = parsed.extras.filter((v) => catOf(v) !== undefined && catOf(v) !== key);
    if (wrong.length) return `${wrong.map(extraLabel).join(", ")} belongs to another question; answer it there`;
    const bad = extrasConflicts(resolveTech(a, f), parsed.extras);
    return bad.length ? bad.join("; ") : undefined;
  }
  if (key === "compliance") {
    if (value === OTHER) return "Type the rule itself, for example: ISO 27001";
    return parseCompliance(value).error;
  }
  if (key === "cloud") {
    if (q.options?.some((x) => x.value === value)) return undefined;
    if (value === OTHER) return "Type the cloud itself, for example: DigitalOcean";
    return CUSTOM_TECH_RE.test(value) ? undefined : "Use 2 to 60 letters, digits or . + # / _ - for the cloud name";
  }
  if ((TECH_KEYS as readonly string[]).includes(key)) {
    const k = key as TechKey;
    if (isKnownTech(k, value)) return q.options?.find((x) => x.value === value)?.disabledReason;
    if (value === OTHER) return "Type the technology itself, for example: Elixir Phoenix";
    return CUSTOM_TECH_RE.test(value) ? undefined : "Use 2 to 60 letters, digits or . + # / _ - for the technology name";
  }
  if (q.options) {
    const o = q.options.find((x) => x.value === value);
    if (!o) return `Choose one of: ${q.options.map((x) => x.value).join(", ")}`;
    if (o.disabledReason) return o.disabledReason;
    return undefined;
  }
  if (key === "name") return NAME_RE.test(value) ? undefined : "Use lowercase letters, digits and dashes (max 39 chars)";
  if (key === "existingRepos") return parseExistingRepos(value, a.layout ?? "monorepo").error;
  return undefined;
}
