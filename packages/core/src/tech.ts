/**
 * The technology a product is built with: a frontend, a backend and a database, each chosen
 * separately. Pure: no filesystem, no network.
 *
 * The lists below are suggestions, not limits. Any other technology can be typed in as free text
 * and is built the same way: the coding agent scaffolds it, the CLI measures it through mvpb.json.
 */

export type TechKey = "frontend" | "backend" | "database";
export const TECH_KEYS: readonly TechKey[] = ["frontend", "backend", "database"];

/** "none" means the product has no such part (a static site has no backend or database). */
export const NONE = "none";
/** Shown as the last option of each question; the user types their own technology instead. */
export const OTHER = "other";

export interface TechOption {
  value: string;
  label: string;
  /** Matches the user's own words (lowercase text). Never matches for "none". */
  match: RegExp;
}

const NEVER = /(?!)/;

export const FRONTENDS: readonly TechOption[] = [
  { value: "react", label: "React + TypeScript (Vite)", match: /\breact(\.?js)?\b/ },
  { value: "nextjs", label: "Next.js (React, server-rendered)", match: /\bnext\.?js\b/ },
  { value: "vue", label: "Vue 3 (Vite)", match: /\b(vue(\.?js)?|nuxt)\b/ },
  { value: "angular", label: "Angular", match: /\bangular\b/ },
  { value: "svelte", label: "Svelte / SvelteKit", match: /\bsvelte(kit)?\b/ },
  { value: "solid", label: "SolidJS", match: /\bsolid\.?js\b/ },
  { value: "htmx", label: "Server-rendered HTML (HTMX / templates)", match: /\bhtmx\b/ },
  { value: "flutter-web", label: "Flutter Web", match: /\bflutter\b/ },
  { value: "vanilla", label: "Plain HTML, CSS and JavaScript", match: /\b(vanilla\s+(js|javascript)|plain\s+(html|javascript))\b/ },
];

export const BACKENDS: readonly TechOption[] = [
  { value: "node-express", label: "Node.js + Express (TypeScript)", match: /\bexpress(\.?js)?\b/ },
  { value: "node-nest", label: "Node.js + NestJS", match: /\bnest\.?js\b/ },
  { value: "node-fastify", label: "Node.js + Fastify", match: /\bfastify\b/ },
  { value: "django", label: "Python + Django", match: /\bdjango\b/ },
  { value: "fastapi", label: "Python + FastAPI", match: /\bfast\s?api\b/ },
  { value: "flask", label: "Python + Flask", match: /\bflask\b/ },
  { value: "spring", label: "Java + Spring Boot", match: /\bspring(\s?boot)?\b/ },
  { value: "dotnet", label: "C# + ASP.NET Core", match: /(\basp\.?net\b|\bdotnet\b|\.net\b|\bc#)/ },
  { value: "go", label: "Go", match: /\b(golang|go\s+(api|backend|server|service))\b/ },
  { value: "rails", label: "Ruby on Rails", match: /\b(rails|ruby)\b/ },
  { value: "laravel", label: "PHP + Laravel", match: /\b(laravel|php)\b/ },
  { value: "rust", label: "Rust (Axum)", match: /\b(rust|axum|actix)\b/ },
  { value: NONE, label: "No backend (static site or client-only)", match: NEVER },
];

export const DATABASES: readonly TechOption[] = [
  { value: "postgres", label: "PostgreSQL", match: /\bpostgres(ql)?\b/ },
  { value: "mysql", label: "MySQL / MariaDB", match: /\b(mysql|mariadb)\b/ },
  { value: "sqlite", label: "SQLite", match: /\bsqlite\b/ },
  { value: "mongodb", label: "MongoDB", match: /\bmongo(db)?\b/ },
  { value: "sqlserver", label: "SQL Server", match: /\b(sql\s?server|mssql)\b/ },
  { value: "redis", label: "Redis", match: /\bredis\b/ },
  { value: "dynamodb", label: "DynamoDB", match: /\bdynamo\s?db\b/ },
  { value: NONE, label: "No database", match: NEVER },
];

export const CATALOG: Record<TechKey, readonly TechOption[]> = {
  frontend: FRONTENDS,
  backend: BACKENDS,
  database: DATABASES,
};

export const DEFAULT_TECH: Record<TechKey, string> = { frontend: "react", backend: "node-express", database: "postgres" };

/** What the user named, or undefined for what they did not. */
export type DetectedTech = Partial<Record<TechKey, string>>;

const NO_PARTS = /\b(no|without)\s+(a\s+)?(backend|back-end|server|database|api)\b/;
const STATIC_ASK = /\bstatic\s+(web\s*site|web\s*page|site|page|html)/;
const BROCHURE_ASK =
  /\b(landing\s+page|brochure\s+site|portfolio\s+(web\s*)?site|marketing\s+(web\s*)?site|one[- ]page\s+(web\s*)?site|single[- ]page\s+(web\s*)?site)\b/;
const DYNAMIC_ASK = /\b(log\s?in|sign\s?(in|up)|accounts?|authentication|database|dashboard|admin|checkout|payments?|real[- ]time|crud)\b/;

/**
 * The technology the requirement explicitly names ("Django" is the Django backend, "MongoDB" the
 * Mongo database). A clear ask for a static or brochure-style site, or "no backend / no database",
 * means there is no backend and no database. Whatever the user did not name stays undefined and is
 * asked at setup, so nothing is chosen silently.
 */
export function detectTech(requirement: string): DetectedTech {
  const t = requirement.toLowerCase();
  const out: DetectedTech = {};
  for (const key of TECH_KEYS) {
    const hit = CATALOG[key].find((o) => o.match.test(t));
    if (hit) out[key] = hit.value;
  }
  const explicitNone = NO_PARTS.test(t);
  const staticAsk = STATIC_ASK.test(t) || (BROCHURE_ASK.test(t) && !DYNAMIC_ASK.test(t));
  if ((explicitNone || staticAsk) && !out.backend && !out.database) {
    out.backend = NONE;
    out.database = NONE;
  }
  return out;
}

/** Anything not in the lists is allowed as typed text, within reason. */
export const CUSTOM_TECH_RE = /^[\p{L}\p{N} .+#/_-]{2,60}$/u;

export function isKnownTech(key: TechKey, value: string): boolean {
  return CATALOG[key].some((o) => o.value === value);
}

/** Human label for a chosen value; custom text is shown as typed. */
export function techLabel(key: TechKey, value: string): string {
  return CATALOG[key].find((o) => o.value === value)?.label ?? value;
}

/** One label for the whole choice, kept in the setup answers as `stack`. */
export const stackLabel = (t: DetectedTech): string => TECH_KEYS.map((k) => t[k] ?? "?").join("+");

/** A product with no backend is a static site: one repo, no API, no database, no sign-in. */
export const isStaticSite = (t: DetectedTech): boolean => t.backend === NONE;
