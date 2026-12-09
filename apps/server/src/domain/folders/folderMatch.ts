const WORD_CHAR = /[\p{L}\p{N}]/u;

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** One spelling for comparing names: Unicode composed, lower case. */
export function foldName(text: string): string {
  return text.normalize("NFC").toLowerCase();
}

/** "side proj" becomes ["side", "proj"]; path separators split too, so "code\app" works. */
export function prepareQuery(query: string): string[] {
  return foldName(query)
    .split(/[\s\\/]+/)
    .filter((token) => token !== "");
}

/**
 * How well one word of the query matches one folder name, 0 for no match. Both sides are folded.
 * The bands never overlap: exact 100, prefix 80 to 92, word start 62 to 72, substring 44 to 52,
 * scattered letters 8 to 30.
 */
export function scoreToken(token: string, text: string): number {
  if (token === "" || text === "") return 0;
  if (text === token) return 100;
  const closeness = token.length / text.length;
  if (text.startsWith(token)) return 80 + 12 * closeness;
  if (startsAWord(text, token)) return 62 + 10 * closeness;
  if (text.includes(token)) return 44 + 8 * closeness;
  return scatteredScore(token, text);
}

function startsAWord(text: string, token: string): boolean {
  let at = text.indexOf(token, 1);
  while (at > 0) {
    const before = text[at - 1] ?? "";
    if (!WORD_CHAR.test(before)) return true;
    at = text.indexOf(token, at + 1);
  }
  return false;
}

/**
 * The letters of the token appear in order, with gaps: "wsrv" in "web-server". The letters must
 * sit close together; "side" does not match "sphinxcontrib-devhelp", where they are spread wide.
 */
function scatteredScore(token: string, text: string): number {
  let from = 0;
  let run = 0;
  let bonus = 0;
  let previous = -2;
  let first = -1;
  for (const letter of token) {
    const at = text.indexOf(letter, from);
    if (at < 0) return 0;
    if (first < 0) first = at;
    if (at === previous + 1) {
      run += 1;
      bonus += 3 + Math.min(run, 3);
    } else {
      run = 0;
      const before = at === 0 ? "" : (text[at - 1] ?? "");
      if (at === 0 || !WORD_CHAR.test(before)) bonus += 4;
    }
    previous = at;
    from = at + letter.length;
  }
  if (previous - first + 1 > token.length * 2 + 2) return 0;
  return Math.min(30, 8 + bonus);
}

/** Every word must match the name; words typed in the order the name has them score a little more. */
export function matchName(tokens: readonly string[], name: string): number {
  if (tokens.length === 0) return 0;
  let total = 0;
  let inOrder = true;
  let cursor = 0;
  for (const token of tokens) {
    const score = scoreToken(token, name);
    if (score === 0) return 0;
    total += score;
    const at = name.indexOf(token, cursor);
    if (at < 0) inOrder = false;
    else cursor = at + token.length;
  }
  const average = total / tokens.length;
  return Math.min(100, average + (tokens.length > 1 && inOrder ? 4 : 0));
}

/**
 * "side proj" also finds a folder called "proj" inside a folder called "side": the last word
 * matches the name and each earlier word matches a folder above it, in order.
 */
export function matchPath(
  tokens: readonly string[],
  name: string,
  ancestors: readonly string[],
): number {
  if (tokens.length < 2) return 0;
  const lastScore = scoreToken(tokens[tokens.length - 1] ?? "", name);
  if (lastScore === 0) return 0;
  let from = 0;
  let total = 0;
  for (const token of tokens.slice(0, -1)) {
    let found = 0;
    let index = from;
    for (; index < ancestors.length; index += 1) {
      found = scoreToken(token, ancestors[index] ?? "");
      if (found > 0) break;
    }
    if (found === 0) return 0;
    total += found;
    from = index + 1;
  }
  return 0.65 * lastScore + 0.2 * (total / (tokens.length - 1));
}

/** The best way this folder matches the query; `ancestors` is read only when the name alone fails. */
export function matchFolder(
  tokens: readonly string[],
  name: string,
  ancestors: () => readonly string[],
): number {
  const byName = matchName(tokens, name);
  if (byName > 0 || tokens.length < 2) return byName;
  return matchPath(tokens, name, ancestors());
}

export interface RankSignals {
  isGitRepo: boolean;
  /** When the folder (or its `.git`) last changed, in epoch ms; null when unknown. */
  mtimeMs: number | null;
  /** Levels below the search root; 0 is the root itself. */
  depth: number;
  /** The folder sits directly in a folder that already holds one of the owner's projects. */
  besideProjects: boolean;
}

/** Bonus for recent activity, in the zoxide style: the newer, the more. */
export function recencyBonus(mtimeMs: number | null, nowMs: number): number {
  if (mtimeMs === null) return 0;
  const age = Math.max(0, nowMs - mtimeMs);
  if (age <= HOUR_MS) return 16;
  if (age <= DAY_MS) return 12;
  if (age <= 7 * DAY_MS) return 8;
  if (age <= 30 * DAY_MS) return 5;
  if (age <= 365 * DAY_MS) return 2;
  return 0;
}

export function depthPenalty(depth: number): number {
  return depth <= 1 ? 0 : Math.min(10, 2.5 * (depth - 1));
}

/** A match score plus what makes a folder worth opening. Zero stays zero: no match, no rank. */
export function rankScore(match: number, signals: RankSignals, nowMs: number): number {
  if (match <= 0) return 0;
  let score = match;
  if (signals.isGitRepo) score += 18;
  if (signals.besideProjects) score += 6;
  score += recencyBonus(signals.mtimeMs, nowMs);
  score -= depthPenalty(signals.depth);
  return Math.max(0.01, Math.round(score * 100) / 100);
}
