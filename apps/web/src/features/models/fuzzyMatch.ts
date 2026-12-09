/** fzf-style matching: a subsequence, scored for runs, word starts and prefixes. */

const SCORE_MATCH = 16;
const BONUS_FIRST = 12;
const BONUS_BOUNDARY = 8;
const BONUS_CAMEL = 5;
const BONUS_CONSECUTIVE = 10;
const BONUS_PREFIX = 24;
const BONUS_EXACT = 24;
const PENALTY_GAP_START = 3;
const PENALTY_GAP_EXTEND = 1;
const PENALTY_LEADING = 0.05;

export interface FuzzyMatch {
  score: number;
  /** Indices into the text of the matched characters. */
  positions: number[];
}

function isSeparator(char: string): boolean {
  return (
    char === "/" || char === "-" || char === "_" || char === "." || char === " " || char === ":"
  );
}

function bonusAt(text: string, index: number): number {
  if (index === 0) return BONUS_FIRST;
  const previous = text.charAt(index - 1);
  if (isSeparator(previous)) return BONUS_BOUNDARY;
  const current = text.charAt(index);
  const isLowerThenUpper = previous !== previous.toUpperCase() && current !== current.toLowerCase();
  return isLowerThenUpper ? BONUS_CAMEL : 0;
}

function lowerSameLength(text: string): string {
  const lower = text.toLowerCase();
  if (lower.length === text.length) return lower;
  let out = "";
  for (const char of text) {
    const mapped = char.toLowerCase();
    out += mapped.length === char.length ? mapped : char;
  }
  return out;
}

interface Scratch {
  previous: Float64Array;
  current: Float64Array;
  gap: Float64Array;
  gapFrom: Int32Array;
  trace: Int32Array;
}

let buffers: Scratch = {
  previous: new Float64Array(0),
  current: new Float64Array(0),
  gap: new Float64Array(0),
  gapFrom: new Int32Array(0),
  trace: new Int32Array(0),
};

/**
 * Working arrays for one match, shared by every call: a search runs the matcher thousands of times
 * per keystroke and allocating five typed arrays each time cost more than the matching. Nothing
 * is cleared because the matcher writes every cell it later reads.
 */
function scratch(columns: number, rows: number): Scratch {
  if (buffers.previous.length < columns || buffers.trace.length < columns * rows) {
    const width = Math.max(columns, buffers.previous.length);
    const cells = Math.max(columns * rows, buffers.trace.length);
    buffers = {
      previous: new Float64Array(width),
      current: new Float64Array(width),
      gap: new Float64Array(width),
      gapFrom: new Int32Array(width),
      trace: new Int32Array(cells),
    };
  }
  return buffers;
}

/**
 * Whether `term` is a subsequence of `text` (case-insensitive) and how well: consecutive runs and
 * characters at the start of a word (after `/ - _ . :` or a space, or a camel hump) score more,
 * the start of the text scores most, gaps cost a little. The best alignment wins, found by dynamic
 * programming, so "opus" in "claude-opus-5" lands on the word and not on a scattered `o...p...`.
 */
export function fuzzyMatch(term: string, text: string): FuzzyMatch | null {
  const q = term.toLowerCase();
  const m = q.length;
  if (m === 0) return { score: 0, positions: [] };
  const n = text.length;
  if (m > n) return null;
  const t = lowerSameLength(text);

  let probe = 0;
  for (let j = 0; j < n && probe < m; j++) if (t.charCodeAt(j) === q.charCodeAt(probe)) probe++;
  if (probe < m) return null;

  const { gap, gapFrom, trace } = scratch(n, m);
  let { previous, current } = scratch(n, m);

  for (let i = 0; i < m; i++) {
    const wanted = q.charCodeAt(i);
    for (let j = 0; j < n; j++) {
      if (t.charCodeAt(j) !== wanted) {
        current[j] = -Infinity;
        continue;
      }
      const here = SCORE_MATCH + bonusAt(text, j);
      if (i === 0) {
        current[j] = here - j * PENALTY_LEADING;
        continue;
      }
      let best = -Infinity;
      let from = -1;
      const diagonal = j > 0 ? (previous[j - 1] ?? -Infinity) : -Infinity;
      if (diagonal > -Infinity) {
        best = diagonal + BONUS_CONSECUTIVE;
        from = j - 1;
      }
      const skipped = gap[j] ?? -Infinity;
      if (skipped > best) {
        best = skipped;
        from = gapFrom[j] ?? -1;
      }
      if (best === -Infinity) {
        current[j] = -Infinity;
        continue;
      }
      current[j] = best + here;
      trace[i * n + j] = from;
    }
    if (i < m - 1) {
      let run = -Infinity;
      let runFrom = -1;
      for (let j = 0; j < n; j++) {
        run -= PENALTY_GAP_EXTEND;
        if (j >= 2) {
          const candidate = (current[j - 2] ?? -Infinity) - PENALTY_GAP_START;
          if (candidate > run) {
            run = candidate;
            runFrom = j - 2;
          }
        }
        gap[j] = run;
        gapFrom[j] = runFrom;
      }
    }
    [previous, current] = [current, previous];
  }

  let bestScore = -Infinity;
  let end = -1;
  for (let j = 0; j < n; j++) {
    const value = previous[j] ?? -Infinity;
    if (value > bestScore) {
      bestScore = value;
      end = j;
    }
  }
  if (end < 0 || bestScore === -Infinity) return null;

  const positions = new Array<number>(m);
  let column = end;
  for (let i = m - 1; i >= 0; i--) {
    positions[i] = column;
    if (i > 0) column = trace[i * n + column] ?? -1;
  }
  let score = bestScore;
  if (t.startsWith(q)) score += BONUS_PREFIX;
  if (t === q) score += BONUS_EXACT;
  return { score, positions };
}
