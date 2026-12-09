import type { UsageSummary } from "@chorus/core";
import { useState } from "react";

import { Button } from "@/ui/controls/Button";
import { Icon } from "@/ui/icons/Icon";

import { coverageLine, lastReadText, newestRead } from "./usageModel";

/** The "where these numbers come from" toggle, and the Rescan button that re-reads the records. */
export function UsageFoot({
  summary,
  now,
  rescanning,
  onRescan,
}: {
  summary: UsageSummary;
  now: number;
  rescanning: boolean;
  onRescan(): void;
}) {
  const [open, setOpen] = useState(false);
  const read = lastReadText(newestRead(summary), now);
  return (
    <div className="usage-foot">
      <div>
        <button
          type="button"
          className="usage-sources"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          <Icon
            name="chevron-right"
            size="sm"
            className={
              open
                ? "usage-sources__chevron usage-sources__chevron--open"
                : "usage-sources__chevron"
            }
          />
          Where these numbers come from{read === null ? "" : ` · ${read}`}
        </button>
        {open && (
          <ul className="usage-sources__list">
            {summary.bySource.map((entry) => (
              <li key={entry.source}>{coverageLine(entry)}</li>
            ))}
          </ul>
        )}
      </div>
      <Button
        variant="secondary"
        icon="refresh"
        loading={rescanning || summary.scan.running}
        loadingLabel="Scanning…"
        onClick={onRescan}
      >
        Rescan
      </Button>
    </div>
  );
}
