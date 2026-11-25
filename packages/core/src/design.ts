import type { ProductSpec } from "./spec.js";

/**
 * Design artifacts (spec section 18): architecture, data model, openapi.yaml, page map and
 * specs/*.md with WHEN/THEN scenarios. The CLI checks structure and coverage; the reviewer
 * judges quality. Spec file format:
 *
 *   # <Feature>
 *   ### Requirement R1: <statement>
 *   #### Scenario: <name>
 *   - **WHEN** ...
 *   - **THEN** ...
 */

export interface SpecScenario {
  requirementId: string;
  name: string;
  file: string;
}

export interface DesignIO {
  read(path: string): string | undefined;
  /** Files under a directory (relative paths), or [] when it does not exist. */
  list(dir: string): string[];
}

const REQ_RE = /^###\s+Requirement\s+(R\d+)\s*:/i;
const SCENARIO_RE = /^####\s+Scenario\s*:\s*(.+?)\s*$/i;
const HEADING_RE = /^#{1,4}\s/;

export function parseSpecFile(file: string, text: string): { scenarios: SpecScenario[]; requirementIds: string[]; errors: string[] } {
  const errors: string[] = [];
  const scenarios: SpecScenario[] = [];
  const requirementIds: string[] = [];
  let req: string | undefined;
  let current: { name: string; body: string[]; req: string } | undefined;
  const reqScenarios = new Map<string, number>();

  const closeScenario = () => {
    if (!current) return;
    const body = current.body.join("\n");
    if (/\bWHEN\b/i.test(body) && /\bTHEN\b/i.test(body)) {
      scenarios.push({ requirementId: current.req, name: current.name, file });
      reqScenarios.set(current.req, (reqScenarios.get(current.req) ?? 0) + 1);
    } else {
      errors.push(`${file}: scenario "${current.name}" needs both a WHEN and a THEN`);
    }
    current = undefined;
  };

  for (const line of text.split(/\r?\n/)) {
    const r = line.match(REQ_RE);
    if (r) {
      closeScenario();
      req = r[1]!.toUpperCase();
      requirementIds.push(req);
      continue;
    }
    const s = line.match(SCENARIO_RE);
    if (s) {
      closeScenario();
      if (!req) errors.push(`${file}: scenario "${s[1]}" is not under a "### Requirement R<n>:" heading`);
      else current = { name: s[1]!, body: [], req };
      continue;
    }
    if (HEADING_RE.test(line)) {
      closeScenario();
      continue;
    }
    current?.body.push(line);
  }
  closeScenario();
  for (const id of requirementIds) {
    if (!reqScenarios.get(id)) errors.push(`${file}: requirement ${id} has no valid scenario`);
  }
  return { scenarios, requirementIds, errors };
}

const nonBlank = (s: string | undefined) => (s ?? "").replace(/\s+/g, "").length;

export interface DesignCheck {
  errors: string[];
  scenarios: SpecScenario[];
  /** Product requirements that have at least one valid scenario. */
  covered: string[];
}

export function checkDesign(spec: ProductSpec, io: DesignIO, base: string): DesignCheck {
  const errors: string[] = [];
  const need = (p: string) => {
    const t = io.read(`${base}/${p}`);
    if (t === undefined) errors.push(`${p} is missing`);
    return t;
  };

  const arch = need("architecture.md");
  if (arch !== undefined && nonBlank(arch) < 200) errors.push("architecture.md is too short to describe the components and how they talk");

  const model = need("data-model.md");
  if (model !== undefined) {
    for (const e of spec.entities) {
      if (!model.toLowerCase().includes(e.name.toLowerCase())) errors.push(`data-model.md does not mention entity "${e.name}"`);
    }
  }

  const pages = need("page-map.md");
  if (pages !== undefined) {
    for (const p of spec.pages) {
      if (!pages.toLowerCase().includes(p.name.toLowerCase())) errors.push(`page-map.md does not mention page "${p.name}"`);
    }
  }

  const api = need("openapi.yaml");
  if (api !== undefined) {
    if (!/^openapi:\s*["']?3\.\d/m.test(api)) errors.push('openapi.yaml must start with an "openapi: 3.x" version line');
    const paths = api.match(/^paths:\s*$/m);
    if (!paths) errors.push('openapi.yaml has no "paths:" section');
    else if (!/^\s{2}["']?\/[^\s]*["']?:\s*$/m.test(api.slice(paths.index!))) errors.push("openapi.yaml declares no endpoints under paths");
  }

  const files = io.list(`${base}/specs`).filter((f) => f.endsWith(".md"));
  if (files.length === 0) errors.push("specs/ has no *.md files");
  const scenarios: SpecScenario[] = [];
  const known = new Set(spec.requirements.map((r) => r.id));
  for (const f of files) {
    const text = io.read(`${base}/specs/${f}`) ?? "";
    const parsed = parseSpecFile(`specs/${f}`, text);
    errors.push(...parsed.errors);
    for (const id of parsed.requirementIds) if (!known.has(id)) errors.push(`specs/${f}: requirement ${id} is not in the product spec`);
    scenarios.push(...parsed.scenarios.filter((s) => known.has(s.requirementId)));
  }
  const covered = [...new Set(scenarios.map((s) => s.requirementId))].sort();
  for (const r of spec.requirements) {
    if (!covered.includes(r.id)) errors.push(`requirement ${r.id} has no spec scenario (WHEN/THEN) in specs/`);
  }
  return { errors, scenarios, covered };
}
