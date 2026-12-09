export interface PanelPosition {
  left: number;
  width: number;
  /** Set when the panel opens below its trigger. */
  top?: number;
  /** Set when the panel opens above its trigger. */
  bottom?: number;
  maxHeight: number;
  side: "above" | "below";
}

const PANEL_WIDTH = 480;
const PANEL_MAX_HEIGHT = 440;
const PANEL_MIN_HEIGHT = 200;
/** Room the preferred side needs before the panel stays on it; below this it takes the larger side. */
const COMFORTABLE = 320;
const EDGE = 12;
const GAP = 8;

/**
 * Where a fixed-position panel sits against its trigger: on the preferred side when that side has
 * room, else on the roomier one, clamped inside the viewport. Fixed positioning lets the panel
 * escape a card or a dialog that clips what overflows it.
 */
export function panelPosition(
  trigger: { left: number; top: number; bottom: number },
  viewport: { width: number; height: number },
  preferred: "above" | "below",
): PanelPosition {
  const width = Math.max(240, Math.min(PANEL_WIDTH, viewport.width - 2 * EDGE));
  const left = Math.max(EDGE, Math.min(trigger.left, viewport.width - width - EDGE));
  const room = {
    above: trigger.top - GAP - EDGE,
    below: viewport.height - trigger.bottom - GAP - EDGE,
  };
  const other = preferred === "above" ? "below" : "above";
  const side = room[preferred] >= COMFORTABLE || room[preferred] >= room[other] ? preferred : other;
  const maxHeight = Math.max(PANEL_MIN_HEIGHT, Math.min(PANEL_MAX_HEIGHT, room[side]));
  return side === "above"
    ? { left, width, bottom: viewport.height - trigger.top + GAP, maxHeight, side }
    : { left, width, top: trigger.bottom + GAP, maxHeight, side };
}
