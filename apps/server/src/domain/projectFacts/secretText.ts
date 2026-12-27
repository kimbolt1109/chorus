const NAME =
  "(?:pass(?:word|wd|phrase|code)|pwd|secret|token|credential|(?:api|access|private|secret|license|licence)[ _-]?key)s?";

/** "the password", "the password for staging", but not "the token limit". */
const NAMED = `\\b${NAME}(?:\\s+(?:for|of|on|in|to|at)\\s[^.;:]{1,40}?)?\\s+(?:is|are|was)\\s+`;

const SECRETS: readonly RegExp[] = [
  // Keys whose service gives them a prefix.
  /\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{16,}/,
  /\bgh[opusr]_[A-Za-z0-9]{20,}|\bgithub_pat_\w{20,}|\bglpat-[\w-]{16,}/,
  /\bxox[a-z]-[\w-]{10,}|\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\bAIza[\w-]{20,}|\bya29\.[\w.-]{10,}/,
  /\b(?:npm|hf)_[A-Za-z0-9]{20,}|\bpypi-[\w-]{20,}/,
  /\beyJ[\w-]{10,}\.[\w-]{10,}/,
  /-----BEGIN [A-Z ]*KEY/,
  /\b(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]{16,}/i,
  // An address with a password in it.
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]*:[^\s/@]+@/i,
  // "password: x", "DB_PASSWORD=x".
  new RegExp(`(?:\\b|_)${NAME}["'\`]?\\s*[:=]\\s*\\S`, "i"),
  // "The password is x", where x is quoted, holds a digit, or is the last word.
  new RegExp(`${NAMED}(?:["'\`]|\\S*\\d)`, "i"),
  /\bPIN(?: code)?\s*(?:is|[:=])\s*\d/,
  // Random letters and digits.
  /\b(?=[A-Za-z]*\d)(?=[A-Z0-9]*[a-z])(?=[a-z0-9]*[A-Z])[A-Za-z0-9]{20,}\b/,
  /\b[0-9a-f]{32,}\b/i,
];
const LAST_WORD = new RegExp(`${NAMED}(\\S+?)[.!]?$`, "i");
/** "The password is required" says something about it; "the password is swordfish" gives it away. */
const ABOUT_IT =
  /(?:ed|en|al|ing|able|less)$|^(?:unique|random|empty|long|short|secret|here|there)$/i;

/**
 * Whether a line looks like it holds a password, key or token itself, and not only speaks of one.
 * It may refuse a harmless line, which the owner can word differently.
 */
export function holdsSecret(text: string): boolean {
  if (SECRETS.some((pattern) => pattern.test(text))) return true;
  const last = LAST_WORD.exec(text)?.[1];
  return last !== undefined && !ABOUT_IT.test(last);
}
