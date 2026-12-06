import { useId, type KeyboardEvent, type ReactNode } from "react";

import "./Tabs.css";

interface Tab {
  id: string;
  label: string;
  count?: number;
  disabled?: boolean;
  panel: ReactNode;
}

export function Tabs({
  label,
  items,
  value,
  onChange,
}: {
  label: string;
  items: readonly Tab[];
  value: string;
  onChange(id: string): void;
}) {
  const id = useId();
  const tabId = (key: string) => id + "-tab-" + key;
  const panelId = (key: string) => id + "-panel-" + key;

  function moveFocus(event: KeyboardEvent<HTMLButtonElement>) {
    const tabs = [
      ...(event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(
        "button:not(:disabled)",
      ) ?? []),
    ];
    const current = tabs.indexOf(event.currentTarget);
    let next: number;
    switch (event.key) {
      case "ArrowRight":
        next = (current + 1) % tabs.length;
        break;
      case "ArrowLeft":
        next = (current - 1 + tabs.length) % tabs.length;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = tabs.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    tabs[next]?.focus();
  }

  return (
    <>
      <div className="tabs" role="tablist" aria-label={label}>
        {items.map((item) => (
          <button
            type="button"
            key={item.id}
            className="tab"
            role="tab"
            id={tabId(item.id)}
            aria-controls={panelId(item.id)}
            aria-selected={item.id === value}
            tabIndex={item.id === value ? 0 : -1}
            disabled={item.disabled}
            onClick={() => onChange(item.id)}
            onKeyDown={moveFocus}
          >
            {item.label}
            {item.count !== undefined && <span className="tab__count">{item.count}</span>}
          </button>
        ))}
      </div>
      {items.map((item) => (
        <div
          role="tabpanel"
          id={panelId(item.id)}
          aria-labelledby={tabId(item.id)}
          hidden={item.id !== value}
          tabIndex={0}
          key={item.id}
        >
          {item.panel}
        </div>
      ))}
    </>
  );
}
