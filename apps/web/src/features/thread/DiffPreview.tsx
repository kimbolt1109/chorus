import { previewDiff } from "@chorus/core";
import { useState } from "react";

const DIFF_ROWS = 12;
const FILE_NAMES = /^--- (.+)\n\+\+\+ (.+)\n/;

/**
 * The start of a diff, so the card shows what the approval actually changes, and the rest behind a
 * click. `path` is what the card already says above it.
 */
export function DiffPreview({ diff, path }: { diff: string; path: string }) {
  const [showAll, setShowAll] = useState(false);
  const whole = withoutPath(diff, path).replace(/\n$/, "");
  const lines = previewDiff(whole, DIFF_ROWS).split("\n");
  const hidden = lines.length - DIFF_ROWS;
  return (
    <>
      <pre className="snippet dock__diff" aria-label="Proposed changes">
        {showAll ? whole : lines.slice(0, DIFF_ROWS).join("\n")}
        {!showAll && hidden > 0 && `\n… ${hidden} more line${hidden === 1 ? "" : "s"}`}
      </pre>
      {!showAll && whole.split("\n").length > DIFF_ROWS && (
        <button
          type="button"
          className="btn btn--ghost btn--mini dock__whole"
          onClick={() => setShowAll(true)}
        >
          Show the whole change
        </button>
      )}
    </>
  );
}

/** Leaves out the lines that only repeat `path`; a long one would fill a phone's screen. */
function withoutPath(diff: string, path: string): string {
  const [header, from, to] = FILE_NAMES.exec(diff) ?? [];
  if (header === undefined || from === undefined || to === undefined) return diff;
  const isOwn = (name: string) => withSlashes(name.replace(/^[ab]\//, "")) === withSlashes(path);
  if (!isOwn(to) || !(isOwn(from) || from === "/dev/null")) return diff;
  return (isOwn(from) ? "" : `--- ${from}\n`) + diff.slice(header.length);
}

function withSlashes(path: string): string {
  return path.trim().replaceAll("\\", "/");
}
