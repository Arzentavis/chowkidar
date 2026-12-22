/*
 * Masks secrets in text. The step log, night.json and the report are committed to git, and they can quote output
 * from the target repo's tests and from tirion, so everything written to them goes through redact().
 */

const MASK = "[redacted]";
const MIN_ENV_SECRET_LENGTH = 8;
const SECRET_NAME = /TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|CREDENTIAL/i;

/** Shapes of well-known secrets, for those that belong to the target repo and that Chowkidar cannot know. */
const PATTERNS: readonly (readonly [RegExp, string])[] = [
  [/-----BEGIN [A-Z ]{0,30}PRIVATE KEY-----[^-]*(?:-----END [A-Z ]{0,30}PRIVATE KEY-----)?/g, MASK],
  [/\bgh[opsur]_[\w.-]{16,}/g, MASK],
  [/\bgithub_pat_\w{16,}/g, MASK],
  [/\bglpat-[\w-]{16,}/g, MASK],
  [/\bsq[a-z]_[0-9a-f]{32,}/g, MASK],
  [/\bnpm_[A-Za-z0-9]{30,}/g, MASK],
  [/\bsk-[\w-]{16,}/g, MASK],
  [/\bxox[a-z]-[\w-]{10,}/g, MASK],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}/g, MASK],
  [/\bAIza[\w-]{30,}/g, MASK],
  [/\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/g, MASK],
  [/\b(authorization["']?[:=] ?["']?(?:basic|bearer|token)) [^\s"']+/gi, `$1 ${MASK}`],
  [/\b(bearer) [\w.~+/=-]{16,}/gi, `$1 ${MASK}`],
  [/(:\/\/)[^\s/@]{1,500}@/g, `$1${MASK}@`],
  [/((?:token|secret|password|passwd|api[_-]?key|access[_-]?key)["']? ?[:=] ?["']?)[^\s"',;]{6,}/gi, `$1${MASK}`]
];

const known = new Set<string>();

/** Makes redact() mask this exact value from now on. */
export function registerSecret(value: string): void {
  if (value !== "") known.add(value);
}

function environmentSecrets(): string[] {
  return Object.entries(process.env).flatMap(([name, value]) =>
    value !== undefined && value.length >= MIN_ENV_SECRET_LENGTH && SECRET_NAME.test(name) ? [value] : []
  );
}

/** Call this before shortening text, because half a token no longer matches. */
export function redact(text: string): string {
  // Longest first, so a secret that contains another one is masked whole.
  const values = [...known, ...environmentSecrets()].sort((a, b) => b.length - a.length);
  const masked = values.reduce((result, value) => result.replaceAll(value, MASK), text);
  return PATTERNS.reduce((result, [pattern, replacement]) => result.replaceAll(pattern, replacement), masked);
}

/** A copy of a JSON value with every string in it masked. */
export function redactJson<T>(value: T): T {
  const mask = (_key: string, item: unknown): unknown => (typeof item === "string" ? redact(item) : item);
  return JSON.parse(JSON.stringify(value, mask)) as T;
}
