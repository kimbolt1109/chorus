const REDACTED = "[redacted]";
const FAILURE_MESSAGE_MAX = 4096;

const SECRET_NAME =
  "[A-Za-z0-9_.-]*(?:token|secret|password|passwd|api[_-]?key|credential|session[_-]?id)[A-Za-z0-9_.-]*";

const REPLACEMENTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${REDACTED}`],
  [
    /\b(authorization|proxy-authorization|x-api-key|set-cookie|cookie)\s*[:=]\s*[^\r\n]+/gi,
    `$1: ${REDACTED}`,
  ],
  [
    new RegExp(`(?<![A-Za-z0-9_.-])(${SECRET_NAME})(["']?\\s*[:=]\\s*["']?)[^\\s"',;&]+`, "gi"),
    `$1$2${REDACTED}`,
  ],
  [/\bya29\.[A-Za-z0-9._-]{10,}/g, REDACTED],
  [/\bAIza[0-9A-Za-z_-]{20,}/g, REDACTED],
  [/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/g, REDACTED],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, REDACTED],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]*/g, REDACTED],
];

/** Removes credentials, auth headers and URL query strings (sign-in links) from CLI output. */
export function redactSecrets(text: string): string {
  let result = text.replace(/\bhttps?:\/\/[^\s"'<>]+/gi, (url) => {
    const query = url.search(/[?#]/);
    return query < 0 ? url : `${url.slice(0, query)}?${REDACTED}`;
  });
  for (const [pattern, replacement] of REPLACEMENTS) result = result.replace(pattern, replacement);
  return result;
}

/** Redacts, then cuts to the Failure.message limit. */
export function failureText(text: string, max: number = FAILURE_MESSAGE_MAX): string {
  const clean = redactSecrets(text);
  return clean.length <= max ? clean : `${clean.slice(0, max - 1)}…`;
}

/** The last `max` characters of `text`, redacted; used for stderr tails in failure messages. */
export function redactedTail(text: string, max: number): string {
  const clean = redactSecrets(text).trim();
  return clean.length <= max ? clean : `…${clean.slice(clean.length - max)}`;
}
