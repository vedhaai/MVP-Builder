/**
 * Extra technology layered on the main choice: an ORM, a UI component library, auth, state
 * management, styling, testing. Same rules as the main choice: named in the requirement means used;
 * anything else can be typed in. Known ones are checked against the chosen stack.
 */
import { CUSTOM_TECH_RE, NONE, TECH_KEYS, type DetectedTech, type TechKey } from "./tech.js";

/** The categories setup asks about, in order. Testing tools are only taken from the requirement. */
export const EXTRA_KEYS = ["orm", "ui", "styling", "state", "auth"] as const;
export type ExtraKey = (typeof EXTRA_KEYS)[number];

export interface ExtraOption {
  value: string;
  label: string;
  category: "orm" | "ui" | "styling" | "state" | "auth" | "testing";
  match: RegExp;
  /** Only these values of the main choice work with it; omitted means any. */
  needs?: Partial<Record<TechKey, readonly string[]>>;
}

const NODE = ["node-express", "node-nest", "node-fastify", "nextjs"] as const;
const REACT = ["react", "nextjs"] as const;

export const EXTRAS: readonly ExtraOption[] = [
  { value: "prisma", label: "Prisma (ORM)", category: "orm", match: /\bprisma\b/, needs: { backend: NODE, database: ["postgres", "mysql", "sqlite", "sqlserver", "mongodb"] } },
  { value: "drizzle", label: "Drizzle ORM", category: "orm", match: /\bdrizzle\b/, needs: { backend: NODE, database: ["postgres", "mysql", "sqlite"] } },
  { value: "typeorm", label: "TypeORM", category: "orm", match: /\btypeorm\b/, needs: { backend: NODE } },
  { value: "sequelize", label: "Sequelize", category: "orm", match: /\bsequelize\b/, needs: { backend: NODE, database: ["postgres", "mysql", "sqlite", "sqlserver"] } },
  { value: "mongoose", label: "Mongoose", category: "orm", match: /\bmongoose\b/, needs: { backend: NODE, database: ["mongodb"] } },
  { value: "sqlalchemy", label: "SQLAlchemy", category: "orm", match: /\bsqlalchemy\b/, needs: { backend: ["fastapi", "flask"] } },
  { value: "sqlmodel", label: "SQLModel", category: "orm", match: /\bsqlmodel\b/, needs: { backend: ["fastapi"] } },
  { value: "hibernate", label: "Hibernate / JPA", category: "orm", match: /\b(hibernate|jpa)\b/, needs: { backend: ["spring"] } },
  { value: "efcore", label: "Entity Framework Core", category: "orm", match: /\b(entity\s?framework|ef\s?core)\b/, needs: { backend: ["dotnet"] } },
  { value: "gorm", label: "GORM", category: "orm", match: /\bgorm\b/, needs: { backend: ["go"] } },
  { value: "mui", label: "MUI (Material UI)", category: "ui", match: /\b(mui|material[- ]ui)\b/, needs: { frontend: REACT } },
  { value: "chakra", label: "Chakra UI", category: "ui", match: /\bchakra\b/, needs: { frontend: REACT } },
  { value: "antd", label: "Ant Design", category: "ui", match: /\b(ant\s?design|antd)\b/, needs: { frontend: REACT } },
  { value: "shadcn", label: "shadcn/ui", category: "ui", match: /\bshadcn\b/, needs: { frontend: REACT } },
  { value: "mantine", label: "Mantine", category: "ui", match: /\bmantine\b/, needs: { frontend: REACT } },
  { value: "vuetify", label: "Vuetify", category: "ui", match: /\bvuetify\b/, needs: { frontend: ["vue"] } },
  { value: "primevue", label: "PrimeVue", category: "ui", match: /\bprimevue\b/, needs: { frontend: ["vue"] } },
  { value: "angular-material", label: "Angular Material", category: "ui", match: /\bangular\s+material\b/, needs: { frontend: ["angular"] } },
  { value: "bootstrap", label: "Bootstrap", category: "styling", match: /\bbootstrap\b/ },
  { value: "tailwind", label: "Tailwind CSS", category: "styling", match: /\btailwind(\s?css)?\b/ },
  { value: "sass", label: "Sass / SCSS", category: "styling", match: /\b(sass|scss)\b/ },
  { value: "redux", label: "Redux Toolkit", category: "state", match: /\bredux\b/, needs: { frontend: REACT } },
  { value: "zustand", label: "Zustand", category: "state", match: /\bzustand\b/, needs: { frontend: REACT } },
  { value: "react-query", label: "TanStack Query", category: "state", match: /\b(react[- ]query|tanstack\s+query)\b/ },
  { value: "pinia", label: "Pinia", category: "state", match: /\bpinia\b/, needs: { frontend: ["vue"] } },
  { value: "ngrx", label: "NgRx", category: "state", match: /\bngrx\b/, needs: { frontend: ["angular"] } },
  { value: "nextauth", label: "Auth.js (NextAuth)", category: "auth", match: /\b(next-?auth|auth\.js)\b/, needs: { frontend: ["nextjs"] } },
  { value: "passport", label: "Passport.js", category: "auth", match: /\bpassport(\.?js)?\b/, needs: { backend: NODE } },
  { value: "auth0", label: "Auth0", category: "auth", match: /\bauth0\b/ },
  { value: "clerk", label: "Clerk", category: "auth", match: /\bclerk\b/ },
  { value: "jest", label: "Jest", category: "testing", match: /\bjest\b/ },
  { value: "cypress", label: "Cypress", category: "testing", match: /\bcypress\b/ },
];

/** Extras the requirement names (catalog values), in catalog order. */
export function detectExtras(requirement: string): string[] {
  const t = requirement.toLowerCase();
  return EXTRAS.filter((e) => e.match.test(t)).map((e) => e.value);
}

/** Why a known extra does not fit the chosen technology, one message each. Custom text never conflicts. */
export function extrasConflicts(tech: DetectedTech, extras: readonly string[]): string[] {
  const out: string[] = [];
  for (const v of extras) {
    const e = EXTRAS.find((x) => x.value === v);
    if (!e?.needs) continue;
    for (const key of TECH_KEYS) {
      const ok = e.needs[key];
      const chosen = tech[key];
      if (ok && chosen && !ok.includes(chosen)) {
        out.push(`${e.label} does not work with ${key} "${chosen}" (it needs ${key}: ${ok.join(", ")})`);
      }
    }
  }
  return out;
}

export const MAX_EXTRAS = 12;

/** Parse "prisma, MUI, Zod" into catalog values or the typed text; "none" or empty gives an empty list. */
export function parseExtras(text: string): { extras: string[]; error?: string } {
  const parts = text.split(/[,;]/).map((x) => x.trim()).filter(Boolean);
  if (parts.length === 0 || (parts.length === 1 && parts[0]!.toLowerCase() === NONE)) return { extras: [] };
  if (parts.length > MAX_EXTRAS) return { extras: [], error: `At most ${MAX_EXTRAS} extras` };
  const extras: string[] = [];
  for (const p of parts) {
    if (!CUSTOM_TECH_RE.test(p)) return { extras: [], error: `"${p}" is not a usable name. Use 2 to 60 letters, digits or . + # / _ -` };
    const known = EXTRAS.find((e) => e.value === p.toLowerCase() || e.match.test(p.toLowerCase()));
    const v = known?.value ?? p;
    if (!extras.includes(v)) extras.push(v);
  }
  return { extras };
}

export const extraLabel = (v: string): string => EXTRAS.find((e) => e.value === v)?.label ?? v;
