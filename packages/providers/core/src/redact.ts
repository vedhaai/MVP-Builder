const PATTERNS: RegExp[] = [
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /(AUTHORIZATION:\s*(?:basic|bearer|token)\s+)\S+/gi,
  /(Authorization:\s*(?:basic|bearer|token)\s+)\S+/g,
  /(access_token=)[^&\s]+/g,
  /\bsk-ant-[A-Za-z0-9_-]{20,}/g, // Anthropic
  /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}/g, // OpenAI
  /\bAIza[0-9A-Za-z_-]{35}\b/g, // Google / Gemini
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, // AWS access key id
  /\bnpm_[A-Za-z0-9]{36}\b/g, // npm
  /\bglpat-[A-Za-z0-9_-]{20,}/g, // GitLab
  /\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}/g, // Stripe
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g, // Slack
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, // JWT
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /((?:AccountKey|SharedAccessKey|client_secret|password)=)[^;&\s]+/gi, // connection strings and form fields
  /(\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:)[^\s@/]+(?=@)/gi, // user:password@ in a URL
];

/** What each pattern above finds, in the same order: for messages that name the kind of secret and never the value. */
const LABELS = [
  "GitHub token", "GitHub token", "authorization header", "authorization header", "access token", "Anthropic API key", "OpenAI API key", "Google API key",
  "AWS access key", "npm token", "GitLab token", "Stripe key", "Slack token", "JWT", "private key", "password or key in a connection string", "password in a URL",
];

/** The kinds of secret in this text (empty when none). Never returns the secret itself. */
export function secretKinds(text: string): string[] {
  const found = new Set<string>();
  PATTERNS.forEach((re, i) => {
    re.lastIndex = 0;
    if (re.test(text)) found.add(LABELS[i] ?? "secret");
    re.lastIndex = 0;
  });
  return [...found];
}

/** Remove anything token-shaped, plus any exact secret values, from text the agent can see. */
export function redact(text: string, secrets: string[] = []): string {
  let out = text;
  for (const s of secrets) if (s.length >= 8) out = out.split(s).join("[redacted]");
  for (const re of PATTERNS) {
    out = out.replace(re, (_m, prefix?: string) => (typeof prefix === "string" ? `${prefix}[redacted]` : "[redacted]"));
  }
  return out;
}
