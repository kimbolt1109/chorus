import type { TurnItem } from "@chorus/core";
import { memo } from "react";

import type { PanelTab } from "@/features/panel/Panel";
import { diffStat } from "@/ui/display/Diff";
import { Button } from "@/ui/controls/Button";

import { CutNote } from "./CutNote";

type FileChangeItem = Extract<TurnItem, { type: "file_change" }>;

/** "+12 -3" in the added and removed colours; a side with nothing on it is left out. */
export function DiffStat({ diff }: { diff: string }) {
  const stat = diffStat(diff);
  return (
    <>
      {stat.added > 0 && <span className="editcard__add num">+{stat.added}</span>}
      {stat.removed > 0 && (
        <span className="editcard__del num">
          {"−"}
          {stat.removed}
        </span>
      )}
    </>
  );
}

const KIND_WORD = { add: "new", delete: "deleted", rename: "renamed", modify: "" } as const;

/**
 * One line of chips for the files an edit touched, with their added and removed counts. The diff
 * itself lives in the panel, so the button opens it.
 */
export const EditedFiles = memo(function EditedFiles({
  item,
  onOpenPanel,
}: {
  item: FileChangeItem;
  onOpenPanel?(tab?: PanelTab): void;
}) {
  const unfinished = item.status === "failed" || item.status === "declined";
  return (
    <div className="editcard" role="group" aria-label="Changed files">
      {item.changes.map((change, index) => {
        const word = KIND_WORD[change.kind];
        return (
          <span className="thread-chip thread-chip--mono" key={change.path + index}>
            <span className="truncate" title={change.path}>
              {change.path}
              {change.movePath ? ` → ${change.movePath}` : ""}
            </span>
            {word !== "" && <span className="editcard__kind">{word}</span>}
            {change.diff && <DiffStat diff={change.diff} />}
          </span>
        );
      })}
      {unfinished && (
        <span className="thread-chip thread-chip--warn">
          {item.status === "failed" ? "Failed" : "Declined"}
        </span>
      )}
      {item.changes.some((change) => change.diffTruncated) && <CutNote />}
      {onOpenPanel && (
        <Button variant="ghost" className="btn--chip" onClick={() => onOpenPanel("diff")}>
          Review changes
        </Button>
      )}
    </div>
  );
});
