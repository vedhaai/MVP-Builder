/**
 * A built-in secret scan (no external tool, no network). High-confidence patterns only, so a
 * finding means something: private keys, cloud and provider tokens, and tracked .env files.
 * Known development defaults (the local database password) are allowed.
 */

export interface SecretFinding {
  path: string;
  line: number;
  kind: string;
  /** Never the secret itself. */
  excerpt: string;
}

const PATTERNS: { kind: string; re: RegExp }[] = [
  { kind: "private key", re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY(?: BLOCK)?-----/ },
  { kind: "AWS access key", re: /\bAKIA[0-9A-Z]{16}\b/ },
  { kind: "GitHub token", re: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b/ },
  { kind: "Slack token", re: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/ },
  { kind: "Stripe secret key", re: /\b[sr]k_live_[A-Za-z0-9]{16,}\b/ },
  { kind: "Google API key", re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { kind: "npm token", re: /\bnpm_[A-Za-z0-9]{36}\b/ },
  { kind: "connection string with a real password", re: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^\s:@/]+:(?!postgres\b|password\b|changeme\b|\$\{|<|example|test\b|root\b)[^\s:@/]{8,}@(?!(?:localhost|127\.0\.0\.1|db)(?:[:/\s]|$))[^\s/]+/i },
];

const ENV_FILE = /(^|\/)\.env(\.[a-z]+)?$/i;
const ENV_EXAMPLE = /(^|\/)\.env\.(example|sample|template)$/i;

const redact = (line: string) => line.trim().slice(0, 12) + "…";

export function scanSecrets(files: { path: string; text: string }[]): SecretFinding[] {
  const out: SecretFinding[] = [];
  for (const f of files) {
    if (ENV_FILE.test(f.path) && !ENV_EXAMPLE.test(f.path)) {
      out.push({ path: f.path, line: 1, kind: "environment file committed to git", excerpt: "(file)" });
      continue;
    }
    f.text.split(/\r?\n/).forEach((line, i) => {
      for (const p of PATTERNS) if (p.re.test(line)) out.push({ path: f.path, line: i + 1, kind: p.kind, excerpt: redact(line) });
    });
  }
  return out;
}
