import { useEffect, useRef } from "react";

import { ProviderBadge, type BadgeProvider } from "@/ui/display/ProviderBadge";
import { Icon, type IconName } from "@/ui/icons/Icon";

export interface PopoverEntry {
  id: string;
  label: string;
  detail?: string;
  icon?: IconName;
  provider?: { provider: BadgeProvider; label: string };
  group?: string;
  disabled?: boolean;
  onSelect(): void;
}

export function ComposerPopover({
  id,
  label,
  entries,
  activeIndex,
  loading,
  emptyText,
  onHover,
}: {
  id: string;
  label: string;
  entries: readonly PopoverEntry[];
  activeIndex: number;
  loading?: boolean;
  emptyText: string;
  onHover(index: number): void;
}) {
  const activeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  return (
    <div id={id} className="composer__popover" role="listbox" aria-label={label}>
      {loading && entries.length === 0 ? (
        <div className="composer__popover-empty">Searching…</div>
      ) : entries.length === 0 ? (
        <div className="composer__popover-empty">{emptyText}</div>
      ) : (
        entries.map((entry, index) => {
          const selected = index === activeIndex;
          const previousGroup = index > 0 ? entries[index - 1]?.group : undefined;
          const showGroup = entry.group !== undefined && entry.group !== previousGroup;
          return (
            <div key={entry.id}>
              {showGroup && (
                <div className="composer__popover-group" aria-hidden="true">
                  {entry.group}
                </div>
              )}
              <button
                ref={selected ? activeRef : undefined}
                id={`${id}-opt-${index}`}
                type="button"
                role="option"
                aria-selected={selected}
                disabled={entry.disabled}
                className="composer__popover-item"
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => onHover(index)}
                onClick={entry.onSelect}
              >
                {entry.provider ? (
                  <ProviderBadge {...entry.provider} markOnly />
                ) : entry.icon ? (
                  <Icon name={entry.icon} size="sm" />
                ) : null}
                <span className="composer__popover-label truncate">{entry.label}</span>
                {entry.detail && (
                  <span className="composer__popover-detail truncate">{entry.detail}</span>
                )}
              </button>
            </div>
          );
        })
      )}
    </div>
  );
}
