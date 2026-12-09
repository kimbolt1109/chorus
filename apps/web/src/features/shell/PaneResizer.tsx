import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

export const SIDEBAR_BOUNDS = { min: 220, max: 420, initial: 288 } as const;
export const PANEL_BOUNDS = { min: 320, max: 680, initial: 440 } as const;

const SIDEBAR_KEY = "chorus.sidebarWidth";
const PANEL_KEY = "chorus.panelWidth";

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

function readStoredWidth(key: string, min: number, max: number, fallback: number): number {
  try {
    const raw = localStorage.getItem(key);
    if (raw !== null) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed)) return clamp(parsed, min, max);
    }
  } catch {
    // Ignore storage errors.
  }
  return fallback;
}

function storeWidth(key: string, value: number): void {
  try {
    localStorage.setItem(key, String(value));
  } catch {
    // Ignore storage errors.
  }
}

export function usePaneSizes() {
  const [sidebarWidth, setSidebarWidthState] = useState(() =>
    readStoredWidth(SIDEBAR_KEY, SIDEBAR_BOUNDS.min, SIDEBAR_BOUNDS.max, SIDEBAR_BOUNDS.initial),
  );
  const [panelWidth, setPanelWidthState] = useState(() =>
    readStoredWidth(PANEL_KEY, PANEL_BOUNDS.min, PANEL_BOUNDS.max, PANEL_BOUNDS.initial),
  );

  function setSidebarWidth(next: number) {
    const clamped = clamp(next, SIDEBAR_BOUNDS.min, SIDEBAR_BOUNDS.max);
    setSidebarWidthState(clamped);
    storeWidth(SIDEBAR_KEY, clamped);
  }

  function setPanelWidth(next: number) {
    const clamped = clamp(next, PANEL_BOUNDS.min, PANEL_BOUNDS.max);
    setPanelWidthState(clamped);
    storeWidth(PANEL_KEY, clamped);
  }

  return { sidebarWidth, setSidebarWidth, panelWidth, setPanelWidth };
}

export function PaneResizer({
  side,
  label,
  value,
  min,
  max,
  defaultValue,
  onChange,
}: {
  side: "left" | "right";
  label: string;
  value: number;
  min: number;
  max: number;
  defaultValue: number;
  onChange(next: number): void;
}) {
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    dragRef.current = { startX: event.clientX, startWidth: value };
    setDragging(true);
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (drag === null) return;
    const delta = event.clientX - drag.startX;
    const next = side === "left" ? drag.startWidth + delta : drag.startWidth - delta;
    onChange(next);
  }

  function endDrag(event: PointerEvent<HTMLDivElement>) {
    if (dragRef.current === null) return;
    dragRef.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.shiftKey ? 48 : 16;
    const sign = side === "left" ? 1 : -1;
    if (event.key === "ArrowRight") {
      event.preventDefault();
      onChange(value + step * sign);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      onChange(value - step * sign);
    } else if (event.key === "Home") {
      event.preventDefault();
      onChange(min);
    } else if (event.key === "End") {
      event.preventDefault();
      onChange(max);
    }
  }

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      className={`resizer resizer--${side}` + (dragging ? " resizer--dragging" : "")}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onDoubleClick={() => onChange(defaultValue)}
      onKeyDown={onKeyDown}
    />
  );
}
