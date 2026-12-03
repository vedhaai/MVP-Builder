import { z } from "zod";

const id = (prefix: string) => z.string().regex(new RegExp(`^${prefix}\\d+$`), `expected ${prefix}<number>`);

export const ProductSpec = z.object({
  name: z.string().min(1),
  summary: z.string().min(1),
  roles: z.array(z.object({ name: z.string().min(1), description: z.string() })).min(1),
  entities: z
    .array(
      z.object({
        name: z.string().min(1),
        description: z.string(),
        fields: z.array(z.object({ name: z.string(), type: z.string() })).default([]),
        relationships: z.array(z.string()).default([]),
      }),
    )
    .min(1),
  pages: z
    .array(
      z.object({
        name: z.string().min(1),
        route: z.string().optional(),
        description: z.string(),
        roles: z.array(z.string()).default([]),
      }),
    )
    .min(1),
  journeys: z.array(z.object({ name: z.string().min(1), steps: z.array(z.string()).min(1) })).min(1),
  requirements: z
    .array(
      z.object({
        id: id("R"),
        text: z.string().min(1),
        priority: z.enum(["must", "should", "could"]),
      }),
    )
    .min(1),
  integrations: z.array(z.object({ name: z.string(), purpose: z.string() })).default([]),
  design: z
    .object({
      brandColors: z.array(z.string()).default([]),
      typography: z.string().optional(),
      theme: z.enum(["light", "dark", "system"]).default("system"),
      layout: z.string().optional(),
      /** Designs the user likes: links, image files or short notes. The designer studies them and says what it took from each. */
      references: z.array(z.string()).default([]),
    })
    .default({ brandColors: [], references: [], theme: "system" }),
  assumptions: z.array(z.string()).default([]),
});
export type ProductSpec = z.infer<typeof ProductSpec>;

export const Plan = z.object({
  features: z
    .array(
      z.object({
        id: id("F"),
        title: z.string().min(1),
        description: z.string(),
        requirementIds: z.array(id("R")).min(1),
      }),
    )
    .min(1),
  epics: z
    .array(z.object({ id: id("E"), title: z.string().min(1), featureIds: z.array(id("F")).min(1) }))
    .min(1),
  phases: z
    .array(z.object({ name: z.string().min(1), epicIds: z.array(id("E")).min(1) }))
    .min(1),
});
export type Plan = z.infer<typeof Plan>;

export const jsonSchemaFor = (name: "product-spec" | "plan") =>
  z.toJSONSchema(name === "plan" ? Plan : ProductSpec);

/**
 * A small, valid starting point for each file. Small models write far better JSON when they can copy
 * a working shape and replace the values than when they have to infer it from a JSON Schema.
 */
export const exampleFor = (name: "product-spec" | "plan"): ProductSpec | Plan =>
  name === "plan"
    ? {
        features: [
          { id: "F1", title: "Landing page", description: "The page visitors see first.", requirementIds: ["R1"] },
          { id: "F2", title: "Contact form", description: "Visitors can send a message.", requirementIds: ["R2"] },
        ],
        epics: [{ id: "E1", title: "Public site", featureIds: ["F1", "F2"] }],
        phases: [{ name: "Phase 1", epicIds: ["E1"] }],
      }
    : {
        name: "Example product",
        summary: "One or two sentences on what the product is and who it is for.",
        roles: [{ name: "Visitor", description: "Anyone using the site." }],
        entities: [
          {
            name: "Message",
            description: "A message a visitor sends.",
            fields: [
              { name: "email", type: "string" },
              { name: "body", type: "string" },
            ],
            relationships: [],
          },
        ],
        pages: [{ name: "Home", route: "/", description: "The landing page.", roles: ["Visitor"] }],
        journeys: [{ name: "Send a message", steps: ["Open the home page", "Fill in the form", "Submit"] }],
        requirements: [
          { id: "R1", text: "The home page explains what the product does.", priority: "must" },
          { id: "R2", text: "A visitor can send a message.", priority: "must" },
        ],
        integrations: [],
        design: { brandColors: [], theme: "dark", references: [] },
        assumptions: [],
      };

/** What to add after a failed intake or plan check so an agent can fix the file without guessing. */
export const schemaHint = (name: "product-spec" | "plan"): string =>
  `Fix the file, then run this step again. Do not guess the shape: \`mvpb schema ${name} --example\` prints a valid example you can copy and edit, and \`mvpb schema ${name}\` prints the full schema. Write the file with your file tool (not a shell redirect).`;

const dupes = (ids: string[]) => ids.filter((x, i) => ids.indexOf(x) !== i);

const issues = (e: z.ZodError) => e.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`);

export function parseSpec(text: string): { spec?: ProductSpec; errors: string[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { errors: ["product-spec.json is not valid JSON"] };
  }
  const r = ProductSpec.safeParse(raw);
  if (!r.success) return { errors: issues(r.error) };
  const spec = r.data;
  const errors: string[] = [];
  const roleNames = new Set(spec.roles.map((x) => x.name));
  for (const p of spec.pages) {
    for (const role of p.roles) {
      if (!roleNames.has(role)) errors.push(`page "${p.name}" uses unknown role "${role}"`);
    }
  }
  for (const d of dupes(spec.requirements.map((x) => x.id))) errors.push(`duplicate requirement id ${d}`);
  return errors.length ? { errors } : { spec, errors: [] };
}

export function parsePlan(text: string, spec: ProductSpec): { plan?: Plan; errors: string[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { errors: ["plan.json is not valid JSON"] };
  }
  const r = Plan.safeParse(raw);
  if (!r.success) return { errors: issues(r.error) };
  const plan = r.data;
  const errors: string[] = [];
  const reqIds = new Set(spec.requirements.map((x) => x.id));
  const featIds = new Set(plan.features.map((x) => x.id));
  const epicIds = new Set(plan.epics.map((x) => x.id));
  for (const d of dupes([...plan.features.map((x) => x.id), ...plan.epics.map((x) => x.id)])) {
    errors.push(`duplicate id ${d}`);
  }
  for (const f of plan.features) {
    for (const q of f.requirementIds) if (!reqIds.has(q)) errors.push(`feature ${f.id} cites unknown requirement ${q}`);
  }
  for (const e of plan.epics) {
    for (const f of e.featureIds) if (!featIds.has(f)) errors.push(`epic ${e.id} cites unknown feature ${f}`);
  }
  for (const ph of plan.phases) {
    for (const e of ph.epicIds) if (!epicIds.has(e)) errors.push(`phase "${ph.name}" cites unknown epic ${e}`);
  }
  // traceability starts here: every requirement is covered, every feature sits in an epic and phase
  const covered = new Set(plan.features.flatMap((f) => f.requirementIds));
  for (const q of reqIds) if (!covered.has(q)) errors.push(`requirement ${q} is not covered by any feature`);
  const inEpic = new Set(plan.epics.flatMap((e) => e.featureIds));
  for (const f of featIds) if (!inEpic.has(f)) errors.push(`feature ${f} is not in any epic`);
  const inPhase = new Set(plan.phases.flatMap((p) => p.epicIds));
  for (const e of epicIds) if (!inPhase.has(e)) errors.push(`epic ${e} is not in any phase`);
  return errors.length ? { errors } : { plan, errors: [] };
}

/** Human-readable summary shown to the user when they approve. */
export function renderPlanSummary(spec: ProductSpec, plan: Plan): string {
  const req = new Map(spec.requirements.map((r) => [r.id, r]));
  const lines = [`# ${spec.name}`, spec.summary, ""];
  plan.phases.forEach((ph, i) => {
    lines.push(`Phase ${i + 1}: ${ph.name}`);
    for (const eid of ph.epicIds) {
      const epic = plan.epics.find((e) => e.id === eid)!;
      lines.push(`  Epic ${epic.id}: ${epic.title}`);
      for (const fid of epic.featureIds) {
        const f = plan.features.find((x) => x.id === fid)!;
        lines.push(`    ${f.id} ${f.title} [${f.requirementIds.map((q) => `${q}:${req.get(q)?.priority}`).join(", ")}]`);
      }
    }
  });
  lines.push("", `${spec.requirements.length} requirements, ${plan.features.length} features, ${plan.epics.length} epics.`);
  if (spec.assumptions.length) lines.push("Assumptions:", ...spec.assumptions.map((a) => `  - ${a}`));
  return lines.join("\n");
}
