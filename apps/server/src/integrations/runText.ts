const SENSITIVE_NAME = /(?:api[_-]?key|token|secret|password)/i;

const REDACTED = "[REDACTED]";

/** Text for a stored run: short, and without values that are named like a credential. */
export const safeRunText = (value: string, limit: number): string =>
  value
    .replace(/\bBearer +[A-Za-z0-9._~+/=-]+/gi, `Bearer ${REDACTED}`)
    .replace(
      /(["'])([A-Za-z_][A-Za-z0-9_-]*)\1(\s*:\s*)(["'])((?:\\.|(?!\4)[^\\])*)\4/g,
      (match, quote: string, name: string, separator: string, valueQuote: string) =>
        SENSITIVE_NAME.test(name)
          ? `${quote}${name}${quote}${separator}${valueQuote}${REDACTED}${valueQuote}`
          : match,
    )
    // A name starts once in each word, so that a long word with hyphens stays cheap.
    .replace(
      /(?<!\w|\w-+)([A-Za-z_][\w-]*)(\s*[:=])\s*("[^"]*"|'[^']*'|[^\s,;]+)/g,
      (match, name: string, separator: string) =>
        SENSITIVE_NAME.test(name) ? `${name}${separator}${REDACTED}` : match,
    )
    .slice(0, limit);
