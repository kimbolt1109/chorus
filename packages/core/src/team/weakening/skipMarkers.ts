/** Ways each language switches a test off, or switches every other one off. */
import type { PatchSides, SideLine } from "./patchSides.js";
import type { TestCase } from "./testCases.js";

const SKIP_MARKERS: ReadonlyArray<{ files: RegExp; marker: RegExp }> = [
  {
    files: /\.[cm]?[jt]sx?$/i,
    marker:
      /\b(?:it|test|describe|suite|context|bench)(?:\.\w+)*\.(?:skip|only|todo|fixme|skipIf|runIf|failing)\b|(?<![.\w])(?:xit|xtest|xdescribe|fit|fdescribe)\s*\(|\b(?:it|test|describe|suite)\s*\(.*\b(?:skip|only|todo)\s*:\s*true/,
  },
  // Skipping from inside the test, and an options object on a line of its own.
  {
    files: /\.[cm]?[jt]sx?$/i,
    marker:
      /(?<![.\w])(?:this|ctx|context|t)\.skip\s*\(|^\s*\{\s*(?:skip|only|todo)\s*:\s*(?:true\b|["'`])[^{}]*\}\s*,?\s*$/,
  },
  {
    files: /\.py$/i,
    marker:
      /\b(?:pytest\.(?:mark\.)?(?:skip|skipif|xfail)|unittest\.(?:skip|skipIf|skipUnless|expectedFailure)|skipTest)\b|^\s*@(?:skip|skipIf|skipUnless|expectedFailure)\b|\braise\s+(?:unittest\.)?SkipTest\b/,
  },
  { files: /\.rs$/i, marker: /#\[\s*ignore\b/ },
  {
    files: /\.go$/i,
    marker: /\b[tb]\.(?:Skip|SkipNow|Skipf)\s*\(|^\s*\/\/\s*(?:go:build|\+build)\s+ignore\b/,
  },
  { files: /\.(?:java|kt|kts|scala)$/i, marker: /@(?:Disabled|Ignore)\b/ },
  { files: /\.cs$/i, marker: /\[\s*Ignore\b|\bSkip\s*=\s*"/ },
  { files: /\.rb$/i, marker: /^\s*(?:xit|xdescribe|xcontext|skip|pending)\b/ },
  { files: /\.php$/i, marker: /\bmarkTest(?:Skipped|Incomplete)\b/ },
];

/** A marker line quoted to the owner is cut here. */
const QUOTED_CHARS = 120;

interface Marker {
  /** The line and the test it applies to. */
  key: string;
  text: string;
  hunk: number;
  at: number;
}

/**
 * The first skip marker the change adds; null when it adds none. A removed line makes up only for the
 * same line on the same test. `moved` are tests that arrived unchanged, markers included.
 */
export function addedSkipMarker(
  path: string,
  sides: PatchSides,
  cases: { old: readonly TestCase[]; new: readonly TestCase[] },
  moved: readonly TestCase[],
): string | null {
  const rules = SKIP_MARKERS.filter(({ files }) => files.test(path)).map(({ marker }) => marker);
  const removed = new Map<string, number>();
  for (const { key } of changedMarkers(rules, sides.old, cases.old)) {
    removed.set(key, (removed.get(key) ?? 0) + 1);
  }
  for (const { key, text, hunk, at } of changedMarkers(rules, sides.new, cases.new)) {
    const left = removed.get(key) ?? 0;
    if (left > 0) {
      removed.set(key, left - 1);
      continue;
    }
    const cameWithItsTest = moved.some(
      (test) => test.hunk === hunk && test.start <= at && at < test.end,
    );
    if (!cameWithItsTest) return text.slice(0, QUOTED_CHARS);
  }
  return null;
}

function changedMarkers(
  rules: readonly RegExp[],
  hunks: readonly SideLine[][],
  cases: readonly TestCase[],
): Marker[] {
  return hunks.flatMap((lines, hunk) =>
    lines.flatMap(({ text, changed }, at) => {
      if (!changed || !rules.some((rule) => rule.test(text))) return [];
      // The innermost test around the line.
      const owner = cases
        .filter((test) => test.hunk === hunk && test.start <= at && at < test.end)
        .sort((a, b) => b.start - a.start)[0];
      const line = text.trim();
      return [{ key: `${line}\n${owner?.name ?? ""}`, text: line, hunk, at }];
    }),
  );
}
