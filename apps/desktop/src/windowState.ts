import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export interface WindowBounds {
  width: number;
  height: number;
  x?: number;
  y?: number;
}

export interface WindowState extends WindowBounds {
  maximized: boolean;
}

export interface DisplayArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WindowStateStorage {
  read(filePath: string): string | null;
  write(filePath: string, content: string): void;
}

export interface WindowStateStore {
  readonly filePath: string;
  load(displays?: readonly DisplayArea[]): WindowState;
  save(state: WindowState): void;
}

const DEFAULT_WIDTH = 1440;
const DEFAULT_HEIGHT = 900;
const MIN_WIDTH = 900;
const MIN_HEIGHT = 600;
const MIN_VISIBLE_WIDTH = 100;
const MIN_VISIBLE_HEIGHT = 60;
const STATE_FILENAME = "window-state.json";

export function normalizeWindowState(
  raw: unknown,
  displays: readonly DisplayArea[] = [],
): WindowState {
  const record = isPlainObject(raw) ? raw : {};
  const maximized = record.maximized === true;
  let width = clampDimension(readFiniteNumber(record.width), DEFAULT_WIDTH, MIN_WIDTH);
  let height = clampDimension(readFiniteNumber(record.height), DEFAULT_HEIGHT, MIN_HEIGHT);
  const rawX = readFiniteNumber(record.x);
  const rawY = readFiniteNumber(record.y);

  if (displays.length === 0) {
    if (rawX !== null && rawY !== null) {
      return { width, height, x: Math.round(rawX), y: Math.round(rawY), maximized };
    }
    return { width, height, maximized };
  }

  const primary = displays[0]!;
  if (rawX === null || rawY === null) {
    width = fitToDisplay(width, primary.width, MIN_WIDTH);
    height = fitToDisplay(height, primary.height, MIN_HEIGHT);
    return { width, height, maximized };
  }

  const x = Math.round(rawX);
  const y = Math.round(rawY);
  const matchedDisplay = findBestDisplay({ x, y, width, height }, displays);
  if (matchedDisplay === null) {
    return centerOnDisplay(width, height, primary, maximized);
  }

  width = fitToDisplay(width, matchedDisplay.width, MIN_WIDTH);
  height = fitToDisplay(height, matchedDisplay.height, MIN_HEIGHT);
  const clampedX = clampCoordinate(
    x,
    matchedDisplay.x - width + MIN_VISIBLE_WIDTH,
    matchedDisplay.x + matchedDisplay.width - MIN_VISIBLE_WIDTH,
  );
  const clampedY = clampCoordinate(
    y,
    matchedDisplay.y,
    matchedDisplay.y + matchedDisplay.height - MIN_VISIBLE_HEIGHT,
  );

  return { width, height, x: clampedX, y: clampedY, maximized };
}

export function createWindowStateStore(
  dataDir: string,
  storage: WindowStateStorage = createFileStorage(),
): WindowStateStore {
  const filePath = join(dataDir, STATE_FILENAME);

  return {
    filePath,
    load(displays: readonly DisplayArea[] = []): WindowState {
      const content = storage.read(filePath);
      if (content === null) {
        return normalizeWindowState(null, displays);
      }
      try {
        const parsed: unknown = JSON.parse(content);
        return normalizeWindowState(parsed, displays);
      } catch {
        return normalizeWindowState(null, displays);
      }
    },
    save(state: WindowState): void {
      const normalized = normalizeWindowState(state, []);
      storage.write(filePath, `${JSON.stringify(normalized, null, 2)}\n`);
    },
  };
}

function createFileStorage(): WindowStateStorage {
  return {
    read(filePath: string): string | null {
      try {
        return readFileSync(filePath, "utf8");
      } catch {
        return null;
      }
    },
    write(filePath: string, content: string): void {
      mkdirSync(dirname(filePath), { recursive: true });
      const tempPath = `${filePath}.tmp`;
      try {
        writeFileSync(tempPath, content, "utf8");
        renameSync(tempPath, filePath);
      } catch {
        writeFileSync(filePath, content, "utf8");
      }
    },
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function clampDimension(value: number | null, fallback: number, min: number): number {
  if (value === null || value <= 0) return fallback;
  return Math.max(min, Math.round(value));
}

function fitToDisplay(size: number, displaySize: number, min: number): number {
  const max = Math.max(min, Math.floor(displaySize));
  return Math.min(Math.max(min, size), max);
}

function clampCoordinate(value: number, min: number, max: number): number {
  if (min > max) return min;
  return Math.min(Math.max(value, min), max);
}

function findBestDisplay(
  bounds: { x: number; y: number; width: number; height: number },
  displays: readonly DisplayArea[],
): DisplayArea | null {
  let best: DisplayArea | null = null;
  let bestArea = 0;

  for (const display of displays) {
    const overlapW =
      Math.min(bounds.x + bounds.width, display.x + display.width) - Math.max(bounds.x, display.x);
    const overlapH =
      Math.min(bounds.y + bounds.height, display.y + display.height) -
      Math.max(bounds.y, display.y);
    const titleBarVisible = bounds.y >= display.y && bounds.y < display.y + display.height;
    if (overlapW >= MIN_VISIBLE_WIDTH && overlapH >= MIN_VISIBLE_HEIGHT && titleBarVisible) {
      const area = overlapW * overlapH;
      if (area > bestArea) {
        bestArea = area;
        best = display;
      }
    }
  }

  return best;
}

function centerOnDisplay(
  rawWidth: number,
  rawHeight: number,
  display: DisplayArea,
  maximized: boolean,
): WindowState {
  const width = fitToDisplay(rawWidth, display.width, MIN_WIDTH);
  const height = fitToDisplay(rawHeight, display.height, MIN_HEIGHT);
  const x = Math.round(display.x + Math.max(0, (display.width - width) / 2));
  const y = Math.round(display.y + Math.max(0, (display.height - height) / 2));
  return { width, height, x, y, maximized };
}
