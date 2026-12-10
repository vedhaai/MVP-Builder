/**
 * Files an agent has no reason to read: they hold the owner's secrets, and whatever the agent reads goes into
 * its model's context. `.env.example` is not here: it holds names, not values. The build needs the values only
 * at run time, from the environment.
 */
const ENV_FILES = [".env", ".env.local", ".env.production", ".env.staging", ".env.development", ".env.test", ".envrc"];
const KEY_GLOBS = ["*.pem", "*.key", "*.pfx", "*.p12", "*.jks", "id_rsa*", "id_ed25519*", "id_ecdsa*", "credentials.json", "service-account*.json"];
const HOME_FILES = ["~/.ssh/**", "~/.aws/**", "~/.azure/**", "~/.gnupg/**", "~/.npmrc", "~/.netrc", "~/.config/gh/**", "~/.claude/.credentials.json", "~/.codex/auth.json", "~/.gemini/oauth_creds.json"];

/** Claude Code `Read(...)` deny rules (they also stop Grep and Glob from showing the contents). */
export const READ_DENY = [...ENV_FILES.map((f) => `Read(**/${f})`), ...KEY_GLOBS.map((f) => `Read(**/${f})`), ...HOME_FILES.map((f) => `Read(${f})`)];

/** The shell's way round a Read rule: printing the file. Both shells' spellings. */
// (few rules on purpose: they all travel on one command line, and Windows allows about 32,000 characters)
const PRINTERS = ["cat", "head", "tail", "type", "Get-Content"];
const PRINT_TARGETS = ["*.env", "*.env.*", "*.pem", "*.key", "*id_rsa*", "*credentials.json"];
export const SHELL_READ_DENY = PRINTERS.flatMap((p) => PRINT_TARGETS.flatMap((t) => [`Bash(${p} ${t})`, `PowerShell(${p} ${t})`]));

/** Cursor `Read(...)` deny rules (its CLI settings use the same shape). */
export const CURSOR_READ_DENY = [...ENV_FILES, ...KEY_GLOBS].map((f) => `Read(**/${f})`);
