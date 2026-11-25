const PATTERNS: RegExp[] = [
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /(AUTHORIZATION:\s*(?:basic|bearer|token)\s+)\S+/gi,
  /(Authorization:\s*(?:basic|bearer|token)\s+)\S+/g,
  /(access_token=)[^&\s]+/g,
];

/** Remove anything token-shaped, plus any exact secret values, from text the agent can see. */
export function redact(text: string, secrets: string[] = []): string {
  let out = text;
  for (const s of secrets) if (s.length >= 8) out = out.split(s).join("[redacted]");
  for (const re of PATTERNS) {
    out = out.replace(re, (_m, prefix?: string) => (typeof prefix === "string" ? `${prefix}[redacted]` : "[redacted]"));
  }
  return out;
}
