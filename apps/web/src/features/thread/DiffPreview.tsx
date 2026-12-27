import { previewDiff } from "@chorus/core";
import { useState } from "react";

const DIFF_ROWS = 12;

/** The start of a diff, so the card shows what the approval actually changes, and the rest behind a click. */
export function DiffPreview({ diff }: { diff: string }) {
  const [showAll, setShowAll] = useState(false);
  const whole = diff.replace(/\n$/, "");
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
