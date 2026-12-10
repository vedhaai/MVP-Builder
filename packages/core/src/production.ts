/**
 * Production profile: expected scale, tenancy, compliance and cloud. The answers decide which
 * advanced items are mandatory (see profileRules), and the pre-handover check (missingProductionFiles)
 * verifies the files every production app must ship. Pure: no filesystem, no network.
 */
import { CUSTOM_TECH_RE, NONE, OTHER } from "./tech.js";

export const PROD_KEYS = ["scale", "tenancy", "compliance", "cloud"] as const;
export type ProdKey = (typeof PROD_KEYS)[number];

export interface ProdOption {
  value: string;
  label: string;
}

export const SCALES: readonly ProdOption[] = [
  { value: "small", label: "Small: up to about 1,000 users, steady traffic" },
  { value: "growth", label: "Growth: up to about 100,000 users, traffic spikes expected" },
  { value: "large", label: "Large: hundreds of thousands to millions of users, always on" },
];
export const TENANCIES: readonly ProdOption[] = [
  { value: "single", label: "Single tenant: one organisation's data, or individual users" },
  { value: "multi", label: "Multi-tenant SaaS: many organisations, each isolated from the others" },
];
export const COMPLIANCES: readonly ProdOption[] = [
  { value: NONE, label: "None" },
  { value: "gdpr", label: "GDPR (EU personal data)" },
  { value: "hipaa", label: "HIPAA (US health data)" },
  { value: "soc2", label: "SOC 2 (customer security audits)" },
  { value: "pci", label: "PCI DSS (card payments)" },
  { value: "dpdp", label: "DPDP Act (personal data of people in India)" },
  { value: "ccpa", label: "CCPA/CPRA (California residents)" },
  { value: "lgpd", label: "LGPD (personal data of people in Brazil)" },
  { value: "coppa", label: "Children's data (under 13, or under 18 where local law says so)" },
];
export const CLOUDS: readonly ProdOption[] = [
  { value: "azure", label: "Microsoft Azure" },
  { value: "aws", label: "Amazon Web Services" },
  { value: "gcp", label: "Google Cloud" },
  { value: "self-hosted", label: "Self-hosted: Docker or Kubernetes on your own servers" },
];

export const PROD_DEFAULTS: Record<ProdKey, string> = { scale: "small", tenancy: "single", compliance: NONE, cloud: "azure" };

export const PROD_PROMPT: Record<ProdKey, string> = {
  scale: "How many users should this handle? This decides queues, caching, autoscaling and load testing.",
  tenancy: "Is this multi-tenant (many organisations, each isolated), or single tenant?",
  compliance: "Which compliance rules apply (several can be separated by commas)? Or none.",
  cloud: "Which cloud will it run on? This decides the infrastructure-as-code tool and deployment files.",
};

export const prodOptions = (key: ProdKey): ProdOption[] => {
  const base = key === "scale" ? SCALES : key === "tenancy" ? TENANCIES : key === "compliance" ? COMPLIANCES : CLOUDS;
  return key === "scale" || key === "tenancy" ? [...base] : [...base, { value: OTHER, label: "Something else: type the name" }];
};

export type ProdProfile = Record<ProdKey, string>;

/** What the requirement names, so those questions are skipped. Only unambiguous words count. */
export function detectProduction(requirement: string): Partial<ProdProfile> {
  const t = requirement.toLowerCase();
  const out: Partial<ProdProfile> = {};
  if (/\bmulti[- ]?tenan(t|cy)\b/.test(t)) out.tenancy = "multi";
  // Plain words count too ("card payments", "users in the EU"), so nobody needs to know the rule's name. They are
  // kept narrow: a wrong guess adds work, and silently skips the question.
  const comp = [
    /\b(gdpr|european union)\b|\beu\b|\b(users|customers|clients|residents|citizens|visitors) (in|from) (the )?(eu|europe|european union|uk)\b|\b(eu|european|uk) (users|customers|clients|residents|citizens|market)\b|^\s*[-*]?\s*users in the eu:\s*yes\b/m.test(t) && "gdpr",
    /\b(hipaa|protected health information|medical records?|health records?|patient (records?|data|portal|information))\b|^\s*[-*]?\s*health data:\s*yes\b/m.test(t) && "hipaa",
    /\bsoc ?2\b/.test(t) && "soc2",
    /\bpci([- ]?dss)?\b|\b(stripe|razorpay|paypal|braintree|adyen)\b|\b(credit|debit|bank) cards?\b|\b(card|online) payments?\b|\b(take|taking|accept|accepting|process|processing) payments?\b|\bcheckout\b|^\s*[-*]?\s*card payments:\s*yes\b/m.test(t) && "pci",
    /\b(dpdp|digital personal data protection)\b|\b(india|indian) (users|customers|clients|residents|market)\b|\b(users|customers|clients|residents) in india\b|^\s*[-*]?\s*users in india:\s*yes\b/m.test(t) && "dpdp",
    /\b(ccpa|cpra)\b|\b(california|californian) (users|customers|clients|residents)\b|\b(users|customers|residents) in california\b/.test(t) && "ccpa",
    /\blgpd\b|\b(brazil|brazilian) (users|customers|clients|residents|market)\b|\b(users|customers|residents) in brazil\b/.test(t) && "lgpd",
    /\bcoppa\b|\bchildren'?s? (data|accounts?|app|users)\b|\b(kids|children)'? (app|accounts?|users)\b|\busers? (under|below) 1[368]\b|\bunder[- ]1[368] users\b|\bminors\b|^\s*[-*]?\s*children'?s? data:\s*yes\b/m.test(t) && "coppa",
  ].filter(Boolean) as string[];
  if (comp.length > 0) out.compliance = comp.join(",");
  if (/\bazure\b/.test(t)) out.cloud = "azure";
  else if (/\baws\b|\bamazon web services\b/.test(t)) out.cloud = "aws";
  else if (/\b(gcp|google cloud)\b/.test(t)) out.cloud = "gcp";
  if (/\b(millions? of users|million users)\b/.test(t)) out.scale = "large";
  return out;
}

/** Parse a compliance answer: "none", "gdpr, hipaa" or typed text. */
export function parseCompliance(text: string): { values: string[]; error?: string } {
  const parts = text.split(/[,;]/).map((x) => x.trim()).filter(Boolean);
  if (parts.length === 0 || (parts.length === 1 && parts[0]!.toLowerCase() === NONE)) return { values: [] };
  const values: string[] = [];
  for (const p of parts) {
    if (!CUSTOM_TECH_RE.test(p)) return { values: [], error: `"${p}" is not a usable name. Use 2 to 60 letters, digits or . + # / _ -` };
    const v = p.toLowerCase().replace(/[\s-]/g, "");
    const known = COMPLIANCES.find((c) => c.value === v)?.value ?? p;
    if (!values.includes(known)) values.push(known);
  }
  return { values };
}

export function resolveProduction(answers: Partial<Record<ProdKey, string>>, detected: Partial<ProdProfile> | undefined): Partial<ProdProfile> {
  const out: Partial<ProdProfile> = {};
  for (const k of PROD_KEYS) {
    const v = answers[k] ?? detected?.[k];
    if (v) out[k] = v;
  }
  return out;
}

/** The profile with defaults filled in, for a build that has finished setup. */
export const fullProfile = (p: Partial<ProdProfile>): ProdProfile => {
  const out = { ...PROD_DEFAULTS };
  for (const k of PROD_KEYS) if (p[k]) out[k] = p[k]!;
  return out;
};

const IAC: Record<string, string> = {
  azure: "Bicep (infra/*.bicep) deployed from GitHub Actions with OIDC, no stored cloud keys",
  aws: "Terraform or AWS CDK in infra/, deployed from GitHub Actions with OIDC, no stored cloud keys",
  gcp: "Terraform in infra/, deployed from GitHub Actions with workload identity, no stored cloud keys",
  "self-hosted": "Kubernetes manifests or a Helm chart in infra/, plus the docker-compose file for single-host runs",
};

/**
 * The mandatory items this profile adds on top of the baseline in the production standards.
 * One line each; the agent builds them, the reviewer checks them, the CLI lists them in the handover.
 */
export function profileRules(p: ProdProfile, opts: { staticSite?: boolean } = {}): string[] {
  const out: string[] = [];
  out.push(`Cloud ${p.cloud}: infrastructure as code with ${IAC[p.cloud] ?? `the tool that is standard for ${p.cloud}`}; document the deploy and rollback in docs/runbook.md.`);
  if (opts.staticSite) {
    out.push("Static site: deploy to a CDN-backed static host, long-cache hashed assets, security headers set at the host.");
    return out;
  }
  if (p.scale === "small") out.push("Scale small: one app instance behind the platform load balancer is enough; still stateless, with health checks and backups.");
  if (p.scale === "growth" || p.scale === "large") {
    out.push("Scale " + p.scale + ": stateless instances with autoscaling rules in infra/; a job queue with retries and a dead-letter store for slow or retried work; a shared cache (Redis or the cloud's own) with explicit expiry for hot reads; database connection pooling; a CDN for assets; a k6 load test with thresholds (p95 latency, error rate) in docs/production-readiness.md.");
  }
  if (p.scale === "large") {
    out.push("Scale large: a multi-region plan in docs/multi-region.md (data replication, failover, traffic routing); read replicas or partitioning for the largest tables; edge rate limiting; canary or blue-green deploys with automatic rollback; a chaos or failure-injection test plan.");
  }
  if (p.tenancy === "multi") {
    out.push("Multi-tenant: a tenant id on every tenant-owned row, enforced in the data layer (row-level security where the database supports it); organisation roles and invitations; per-tenant rate limits; tenant id in every log line and audit entry; a test proving one tenant can never read or write another's data.");
  }
  const compliance = parseCompliance(p.compliance).values;
  for (const c of compliance) {
    if (c === "gdpr") out.push("GDPR: data export and account-deletion endpoints, a retention period per data type, consent records, no personal data in logs, a documented list of processors (docs/compliance.md).");
    else if (c === "hipaa") out.push("HIPAA: encryption at rest and in transit for all health data, an audit entry for every read or write of it, minimum-necessary access by role, no health data in logs or error reports, a cloud region and plan that sign a BAA (docs/compliance.md).");
    else if (c === "soc2") out.push("SOC 2: audit logs that cannot be edited, access through roles with a documented review, all changes through reviewed pull requests, a tested backup restore, an incident process in docs/runbook.md (docs/compliance.md).");
    else if (c === "pci") out.push("PCI DSS: never store, log or touch card numbers; use the payment provider's hosted fields or checkout so the app stays in the lightest scope (SAQ A); webhooks verified by signature (docs/compliance.md).");
    else if (c === "dpdp") out.push("DPDP Act (India): a plain-language notice before collecting personal data saying what it is for, consent that can be withdrawn as easily as it was given, data export, correction and erasure on request, a named grievance contact, breach notification steps, no more data than the purpose needs (docs/compliance.md).");
    else if (c === "ccpa") out.push("CCPA/CPRA (California): a privacy notice at the point of collection, access and deletion requests, a clear 'Do Not Sell or Share My Personal Information' choice if any data is shared for advertising, no discrimination for using these rights (docs/compliance.md).");
    else if (c === "lgpd") out.push("LGPD (Brazil): a stated legal basis for each use of personal data, data export, correction and erasure on request, a named contact for data questions, breach notification steps (docs/compliance.md).");
    else if (c === "coppa") out.push("Children's data: an age check before any account is made, verifiable parent consent where the user is under 13, no behavioural advertising or third-party trackers for children, collect only what the feature needs, and a way for a parent to see and delete the child's data (docs/compliance.md).");
    else out.push(`Compliance ${c}: read its current official requirements, list how each applies in docs/compliance.md, and build the controls it needs.`);
  }
  return out;
}

/**
 * What no tool can do for the owner. Listed in the handover so nobody assumes the build covered it: an agent can
 * write a privacy policy template, but only a person signs a data agreement, registers a business or has a lawyer
 * read the text. Pure and plain: no legal words without saying what to do.
 */
export function ownerTasks(p: ProdProfile, opts: { staticSite?: boolean } = {}): string[] {
  const out: string[] = [];
  out.push("Have a lawyer read any legal text in the product (privacy policy, terms, cookie notice). It was written by an AI as a template, not as legal advice, and it can only describe what the app does, not what your business has agreed to.");
  out.push("Replace every placeholder (names, addresses, phone numbers, prices, photos, \"coming soon\" text) with the real thing. Search the product for them before you launch.");
  out.push("Buy your domain, point it at the site, and check the address opens over https with no warnings.");
  if (!opts.staticSite) {
    out.push(`Own the ${p.cloud} account the app runs on: create it under your name or company, set the deploy settings listed in docs/runbook.md, and set a spending alert so a mistake cannot become a surprise bill.`);
    out.push("Test a restore from backup once, by hand, and write down the date. A backup nobody has restored is a guess.");
    out.push("Decide who gets the alerts when the app breaks (an email address or a phone), and check they arrive.");
    out.push("If the app sends email, set SPF, DKIM and DMARC for your sending domain so the mail is not treated as spam.");
  }
  for (const c of parseCompliance(p.compliance).values) {
    if (c === "gdpr") out.push("GDPR: sign a data processing agreement with each company that handles your users' data (the list is in docs/compliance.md), give people a contact for data requests, and know who you tell, and within 72 hours, if personal data leaks.");
    else if (c === "hipaa") out.push("HIPAA: sign a business associate agreement with your cloud and every vendor that touches health data, do and write down a risk assessment, and train anyone with access. The build cannot make an app HIPAA compliant by itself.");
    else if (c === "soc2") out.push("SOC 2: choose an auditor, write the policies the audit asks for and collect the evidence over time. The build supplies the controls, not the audit.");
    else if (c === "pci") out.push("PCI DSS: open a live account with your payment provider, finish the provider's self-assessment questionnaire (usually SAQ A) every year, and switch from test keys to live keys only after a real test payment works.");
    else if (c === "dpdp") out.push("DPDP (India): name a person who answers privacy complaints and publish how to reach them, and check with a lawyer whether your business must register or appoint further officers.");
    else if (c === "ccpa") out.push("CCPA/CPRA (California): check with a lawyer whether your business meets the thresholds, and if it does, publish the required privacy notice and a way to opt out of sale or sharing.");
    else if (c === "lgpd") out.push("LGPD (Brazil): name a person responsible for data questions and publish how to reach them, and have a lawyer confirm the legal basis you rely on for each use of personal data.");
    else if (c === "coppa") out.push("Children's data: have a lawyer confirm which age limits and consent rules apply where your users live, and decide how a parent proves who they are. Do not launch to children before that.");
    else out.push(`Compliance ${c}: ask someone qualified what it requires of your business beyond the code, and write it down in docs/compliance.md.`);
  }
  return out;
}

/** Markdown the agents read: the profile and its mandatory items. Written next to the spec at setup. */
export function profileMarkdown(p: ProdProfile, opts: { staticSite?: boolean } = {}): string {
  return [
    "# Production profile",
    "",
    "Chosen at setup. The items below are mandatory on top of the production standards; the reviewer checks each one and the CLI refuses to hand over until they are done.",
    "",
    `- Expected scale: ${p.scale}`,
    `- Tenancy: ${p.tenancy}`,
    `- Compliance: ${p.compliance}`,
    `- Cloud: ${p.cloud}`,
    "",
    "## Mandatory for this profile",
    ...profileRules(p, opts).map((r) => `- ${r}`),
    "",
  ].join("\n");
}

export interface FileIo {
  read(path: string): string | undefined;
  list(dir: string): string[];
}

export interface RepoDirs {
  main?: { dir: string };
  spec?: { dir: string };
  web?: { dir: string };
  api?: { dir: string };
}

/**
 * Pre-handover check: the files a production app must ship. Returns one message per missing file.
 * Looks in the repos recorded at setup; the server code repo (main or api) needs a Dockerfile and
 * infra/, every code repo needs a CI workflow, and the primary repo needs the docs.
 */
export function missingProductionFiles(io: FileIo, repos: RepoDirs, profile: ProdProfile, opts: { staticSite?: boolean } = {}): string[] {
  const out: string[] = [];
  const code = [repos.main, repos.web, repos.api].filter((r): r is { dir: string } => !!r);
  const server = repos.api ?? repos.main;
  const primary = repos.spec ?? repos.main;
  if (!primary || code.length === 0) return ["setup did not record the repos, so the files cannot be checked"];
  for (const r of code) {
    if (io.list(`${r.dir}/.github/workflows`).filter((f) => /\.ya?ml$/.test(f)).length === 0) out.push(`${r.dir}/.github/workflows: no CI workflow (needs lint, typecheck, tests and the build)`);
  }
  if (server) {
    if (!opts.staticSite && io.read(`${server.dir}/Dockerfile`) === undefined) out.push(`${server.dir}/Dockerfile: missing (multi-stage, non-root, health check)`);
    if (io.list(`${server.dir}/infra`).length === 0) out.push(`${server.dir}/infra/: no infrastructure as code for ${profile.cloud}`);
    if (!opts.staticSite && io.read(`${server.dir}/docker-compose.yml`) === undefined && io.read(`${server.dir}/docker-compose.yaml`) === undefined && io.read(`${server.dir}/compose.yaml`) === undefined) {
      out.push(`${server.dir}/docker-compose.yml: missing (local run with the database)`);
    }
  }
  const docs = ["runbook.md", "production-readiness.md"];
  if (parseCompliance(profile.compliance).values.length > 0) docs.push("compliance.md");
  if (!opts.staticSite && profile.scale === "large") docs.push("multi-region.md");
  for (const d of docs) if (io.read(`${primary.dir}/docs/${d}`) === undefined) out.push(`${primary.dir}/docs/${d}: missing`);
  return out;
}
