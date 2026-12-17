const REDACTED = "[REDACTED]";

const SECRET_PATTERNS: readonly { pattern: RegExp; replace: (match: string, ...groups: string[]) => string }[] = [
  { pattern: /sk-[A-Za-z0-9_-]{12,}/g, replace: () => REDACTED },
  { pattern: /gh[pousr]_[A-Za-z0-9]{16,}/g, replace: () => REDACTED },
  { pattern: /github_pat_[A-Za-z0-9_]{20,}/g, replace: () => REDACTED },
  { pattern: /AKIA[0-9A-Z]{16}/g, replace: () => REDACTED },
  { pattern: /xox[baprs]-[A-Za-z0-9-]{10,}/g, replace: () => REDACTED },
  { pattern: /(Bearer\s+)[A-Za-z0-9._~+/-]{8,}=*/gi, replace: (_m, prefix = "") => `${prefix}${REDACTED}` },
  {
    pattern: /((?:api[_-]?key|token|secret|password)\s*[:=]\s*)["']?[A-Za-z0-9._~+/-]{8,}["']?/gi,
    replace: (_m, prefix = "") => `${prefix}${REDACTED}`
  }
];

export interface Redactor {
  redactString(text: string): string;
  redactValue<T>(value: T): T;
}

export interface RedactorOptions {
  knownSecrets?: readonly (string | undefined)[];
}

export function createRedactor(options: RedactorOptions = {}): Redactor {
  const known = (options.knownSecrets ?? [])
    .filter((value): value is string => typeof value === "string" && value.length >= 6)
    .sort((a, b) => b.length - a.length);

  const redactString = (text: string): string => {
    let out = text;
    for (const secret of known) {
      if (out.includes(secret)) out = out.split(secret).join(REDACTED);
    }
    for (const { pattern, replace } of SECRET_PATTERNS) {
      out = out.replace(pattern, replace as (substring: string, ...args: unknown[]) => string);
    }
    return out;
  };

  const redactValue = <T>(value: T): T => {
    if (typeof value === "string") return redactString(value) as T;
    if (Array.isArray(value)) return value.map((entry) => redactValue(entry)) as T;
    if (value !== null && typeof value === "object") {
      const out: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
        out[key] = redactValue(entry);
      }
      return out as T;
    }
    return value;
  };

  return { redactString, redactValue };
}
