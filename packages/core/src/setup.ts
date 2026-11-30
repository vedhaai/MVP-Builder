/**
 * Setup questions (spec section 7). Pure: no network, no filesystem. The CLI gathers
 * `SetupFacts` (permission pre-checks) and records answers; this decides what to ask next,
 * what is offered, and what the default is.
 */

export const STACKS = [
  { id: "react-node-postgres", label: "Full-stack app: React + TypeScript + Node (Express) + Postgres" },
  { id: "react-django-postgres", label: "Full-stack app: React + TypeScript + Django (Python) + Postgres" },
  { id: "react-static", label: "Static website: React pages, no backend or database" },
] as const;

export const STATIC_STACK = "react-static";
export const DJANGO_STACK = "react-django-postgres";

/**
 * Guess the stack from the user's own words. Only a clear ask for a static site, landing page or
 * similar brochure-style site picks the static stack. Naming Django or Python picks the Django
 * stack. Anything else that needs accounts, stored data or an API (or that never mentions a
 * website) stays on the Node (Express) full-stack default.
 */
export function detectStack(requirement: string): string {
  const t = requirement.toLowerCase();
  const staticAsk =
    /\bstatic\s+(web\s*site|web\s*page|site|page|html)/.test(t) ||
    /\b(landing\s+page|brochure\s+site|portfolio\s+(web\s*)?site|marketing\s+(web\s*)?site|one[- ]page\s+(web\s*)?site|single[- ]page\s+(web\s*)?site)\b/.test(t) ||
    /\b(no|without)\s+(a\s+)?(backend|back-end|server|database|api)\b/.test(t);
  const dynamicAsk =
    /\b(log\s?in|sign\s?(in|up)|accounts?|authentication|database|dashboard|admin|checkout|payments?|real[- ]time|crud)\b/.test(t) &&
    !/\b(no|without)\s+(a\s+)?(backend|back-end|server|database|api)\b/.test(t) &&
    !/\bstatic\s+(web\s*site|web\s*page|site|page|html)/.test(t);
  if (staticAsk && !dynamicAsk) return STATIC_STACK;
  return /\b(django|python)\b/.test(t) ? DJANGO_STACK : STACKS[0].id;
}

export type SetupKey = "platform" | "name" | "owner" | "repoMode" | "layout" | "existingRepos" | "stack" | "board";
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
  /** Stack suggested by the requirement text (see detectStack); the user can still choose. */
  suggestedStack?: string;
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
  if (!a.stack) {
    const suggested = STACKS.find((s) => s.id === f.suggestedStack)?.id ?? STACKS[0].id;
    const separate = a.layout === "separate";
    // a static website has no API, so it always lives in one repo
    const staticOnly = "A static website has no API, so it lives in one repo: choose the monorepo layout to build one";
    return {
      kind: "question",
      question: {
        key: "stack",
        prompt: "What are you building?",
        default: separate && suggested === STATIC_STACK ? STACKS[0].id : suggested,
        options: STACKS.map((o) => ({
          value: o.id,
          label: o.label,
          ...(separate && o.id === STATIC_STACK ? { disabledReason: staticOnly } : {}),
        })),
      },
    };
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
