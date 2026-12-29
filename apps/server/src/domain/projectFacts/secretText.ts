const PASSWORD = "(?:pass(?:word|wd|phrase|code)|pwd)s?";
const NAME = `(?:${PASSWORD}|(?:secret|token|credential|(?:api|access|private|secret|license|licence)[ _-]?key)s?)`;

/** "the password is", "the password for staging is", but not "the token limit is". */
const isSaidOf = (name: string): string =>
  `\\b${name}(?:\\s+(?:for|of|on|in|to|at)\\s[^.;:]{1,40}?)?\\s+(?:is|are|was)\\s+`;

/**
 * Keys carry names such as "gsk_" in front. An underscore counts as part of a word, so `\b` finds no
 * boundary behind it and none of the patterns for random text may start with one.
 */
const SECRETS: readonly RegExp[] = [
  // Keys whose service gives them a prefix, where the random part can hold dashes or is short.
  /\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{16,}/,
  /\bgh[opusr]_[A-Za-z0-9]{20,}|\bgithub_pat_\w{20,}|\bglpat-[\w-]{16,}/,
  /\bxox[a-z]-[\w-]{10,}|\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\bAIza[\w-]{20,}|\bya29\.[\w.-]{10,}|\b(?:figd_|GOCSPX-)[\w-]{20,}/,
  /\b(?:npm|hf)_[A-Za-z0-9]{20,}|\bpypi-[\w-]{20,}/,
  /\beyJ[\w-]{10,}\.[\w-]{10,}/,
  /-----BEGIN [A-Z ]*KEY/,
  /\b(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]{16,}/i,
  // An address with a password in it.
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]*:[^\s/@]+@/i,
  // "password: x", "DB_PASSWORD=x".
  new RegExp(`(?:\\b|_)${NAME}["'\`]?\\s*[:=]\\s*\\S`, "i"),
  // "The password is x", where x is quoted or holds a digit.
  new RegExp(`${isSaidOf(NAME)}(?:["'\`]|\\S*\\d)`, "i"),
  // "its password hunter2", but not "each password sha256 hash".
  new RegExp(
    `\\b${PASSWORD}\\s+(?!(?:sha|md|argon|pbkdf|scrypt|oauth|base)-?\\d)(?=\\S*\\d)(?=\\S*[a-z]|\\d{4})\\S{4,}`,
    "i",
  ),
  // "mysql -phunter2", but not "mysql -p shop" or the ports of "-p3306:3306".
  /\b(?:mysql|mariadb)[\w-]*\b.*\s-p(?!\d+:\d)\S/,
  // "The PIN is 47", but the pin of an LED needs four digits to look like a secret.
  /\bPIN(?: code)?\s*(?:is|[:=])\s*\d/,
  /\bpin(?:[ -]?(?:code|number))?\s*(?:is|[:=])?\s*\d{4,}/i,
  // Random letters and digits.
  /(?<![A-Za-z0-9])(?=[A-Za-z]*\d)(?=[A-Z0-9]*[a-z])(?=[a-z0-9]*[A-Z])[A-Za-z0-9]{20,}/,
  /_(?=[A-Za-z]*\d)[A-Za-z0-9]{20,}/,
  /[0-9a-f]{32}/i,
];

const LAST_WORD = new RegExp(`${isSaidOf(NAME)}(\\S+?)[.!]?$`, "i");
const NEXT_WORD = new RegExp(`${isSaidOf(PASSWORD)}(\\S+?)[.,;:!?)]*(?:\\s|$)`, "i");
/** "The password is required" says something about it; "the password is swordfish" gives it away. */
const ABOUT_IT = /(?:ed|en|al|ing|able|less)$/i;
const ABOUT_IT_WORDS: ReadonlySet<string> = new Set(
  (
    "a an the this that these those its your our my their one each every any no none " +
    "in on at by for from of to with without within per via under inside outside behind after before out up " +
    "as if when where why how what whatever which whichever who whoever because so " +
    "not never always only also still just now then too very currently usually automatically " +
    "set read kept held sent put built made found left lost " +
    "same different unique random empty blank null long short secret safe valid invalid correct wrong " +
    "weak strong plain public private case-sensitive mandatory temporary here there"
  ).split(" "),
);

/** Long enough for the keys of AWS and Azure, which can hold slashes and pluses. */
const BASE64_RUN = /[A-Za-z0-9/+]{30,}/g;
const WORD_PART = /[A-Z]?[a-z]+|[A-Z]+|\d+/g;
/** Real words are longer than this on average; random text changes its kind of letter sooner. */
const RANDOM_PART_LENGTH = 3.5;

/**
 * Whether a line looks like it holds a password, key or token itself, and not only speaks of one.
 * It may refuse a harmless line, which the owner can word differently.
 */
export function holdsSecret(text: string): boolean {
  if (SECRETS.some((pattern) => pattern.test(text))) return true;
  if ((text.match(BASE64_RUN) ?? []).some(isRandom)) return true;
  return [LAST_WORD, NEXT_WORD].some((pattern) => {
    const word = pattern.exec(text)?.[1];
    return word !== undefined && !ABOUT_IT.test(word) && !ABOUT_IT_WORDS.has(word.toLowerCase());
  });
}

/** Tells a key with slashes in it from a path, whose parts are words. */
function isRandom(run: string): boolean {
  if (!/\d/.test(run) || !/[a-z]/.test(run) || !/[A-Z]/.test(run)) return false;
  return run.length / (run.match(WORD_PART)?.length ?? 1) < RANDOM_PART_LENGTH;
}
