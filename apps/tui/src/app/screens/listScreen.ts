import type { Command, KeyStroke } from "@/app/keymap.js";
import type { AppState } from "@/app/state.js";
import {
  detailHeight,
  detailWidth,
  panelRows,
  renderPanel,
  type PanelSection,
} from "@/views/panel.js";
import type { Screen, ScreenHost, ScreenId } from "./types.js";

export interface ListAction<T> {
  /** The key that runs it, as `resolveKey` reports it: one printable character or `enter`. */
  readonly key: string;
  readonly label: string;
  run(host: ScreenHost, data: T, rowId: string | null): Promise<"refresh" | void>;
}

export interface ListScreenSpec<T> {
  readonly id: ScreenId;
  readonly title: string;
  readonly help: string;
  load(host: ScreenHost): Promise<T>;
  sections(host: ScreenHost, data: T): readonly PanelSection[];
  /** `width` is the room for one detail line and `height` the lines that can be seen. */
  detail(
    host: ScreenHost,
    data: T,
    rowId: string | null,
    width: number,
    height: number,
  ): readonly string[];
  readonly actions?: readonly ListAction<T>[];
  /** Called when the selected row changes, so a screen can subscribe to that row. */
  onSelect?(host: ScreenHost, data: T, rowId: string | null): void;
  /** Keys the spec handles itself, before the shared actions. `"refresh"` reloads afterwards. */
  extra?(
    host: ScreenHost,
    data: T,
    command: Command,
    key: KeyStroke,
    rowId: string | null,
  ): Promise<boolean | "refresh">;
}

export interface ListScreen extends Screen {
  /** Loads the list again, unless the owner has left the section. */
  reload(): Promise<void>;
}

/** True when the key press is a plain printable character equal to `target`. */
function isChar(key: KeyStroke, target: string): boolean {
  if (key.ctrl === true || key.meta === true) return false;
  return (key.sequence ?? "") === target || (key.name ?? "").toLowerCase() === target;
}

/**
 * The shared list screen: a sectioned list on the left, detail on the right, `j`/`k` selection,
 * `Enter` and single-letter actions, `r` to reload and `Esc` to go back. Every orchestration screen
 * is one of these.
 */
export function createListScreen<T>(host: ScreenHost, spec: ListScreenSpec<T>): ListScreen {
  let data: T | null = null;
  let loading = true;
  let error: string | null = null;
  let index = 0;
  let selectedId: string | null = null;
  let isOpen = false;

  function sections(): readonly PanelSection[] {
    if (data === null) return [];
    return spec.sections(host, data);
  }

  function currentRowId(): string | null {
    const rows = panelRows(sections());
    if (rows.length === 0) return null;
    const row = rows[Math.max(0, Math.min(index, rows.length - 1))];
    return row?.id ?? null;
  }

  async function refresh(): Promise<void> {
    loading = true;
    error = null;
    try {
      data = await spec.load(host);
      const rows = panelRows(sections());
      const kept = selectedId === null ? -1 : rows.findIndex((row) => row.id === selectedId);
      index = kept >= 0 ? kept : Math.max(0, Math.min(index, rows.length - 1));
      const nextId = rows[index]?.id ?? null;
      if (nextId !== selectedId) {
        selectedId = nextId;
        spec.onSelect?.(host, data, selectedId);
      }
    } catch (caught) {
      error = caught instanceof Error ? caught.message : String(caught);
    } finally {
      loading = false;
    }
  }

  return {
    id: spec.id,
    title: spec.title,
    help: spec.help,

    async enter() {
      isOpen = true;
      await refresh();
    },

    async reload() {
      if (isOpen) await refresh();
    },

    leave() {
      isOpen = false;
      data = null;
    },

    view(width: number, height: number): string[] {
      const rows = panelRows(sections());
      if (rows.length > 0) index = Math.max(0, Math.min(index, rows.length - 1));
      const nextId = rows[index]?.id ?? null;
      if (nextId !== selectedId) {
        selectedId = nextId;
        if (data !== null) spec.onSelect?.(host, data, selectedId);
      }
      const shown = sections();
      const room = [detailWidth(width), detailHeight(shown, width, height)] as const;
      const detail = data === null ? [] : spec.detail(host, data, selectedId, ...room);
      const theme = host.theme();
      return renderPanel({
        title: spec.title,
        help: spec.help,
        sections: shown,
        selectedIndex: index,
        detail,
        width,
        height,
        styler: theme.styler,
        palette: theme.palette,
        glyphs: theme.glyphs,
        loading,
        error,
      });
    },

    async key(command: Command, key: KeyStroke): Promise<boolean> {
      if (data !== null && spec.extra !== undefined) {
        const handled = await spec.extra(host, data, command, key, currentRowId());
        if (handled === "refresh") {
          await refresh();
          return true;
        }
        if (handled) return true;
      }
      if (command.kind === "move") {
        const rows = panelRows(sections());
        if (rows.length === 0) return true;
        index = Math.max(0, Math.min(rows.length - 1, index + command.delta));
        const nextId = rows[index]?.id ?? null;
        if (nextId !== selectedId) {
          selectedId = nextId;
          if (data !== null) spec.onSelect?.(host, data, selectedId);
        }
        return true;
      }
      if (command.kind === "scroll") {
        index = Math.max(0, index + Math.abs(command.delta));
        return true;
      }
      if (isChar(key, "r") && !(spec.actions ?? []).some((action) => action.key === "r")) {
        await refresh();
        return true;
      }
      const actions = spec.actions ?? [];
      const runKey =
        command.kind === "open"
          ? "enter"
          : key.ctrl === true || key.meta === true
            ? null
            : (key.sequence ?? "").toLowerCase();
      if (runKey === null) return false;
      const action = actions.find((candidate) => candidate.key === runKey);
      if (action === undefined) return false;
      const result = await action.run(host, data as T, currentRowId());
      if (result === "refresh") await refresh();
      return true;
    },
  };
}

/** The open thread's workspace, falling back to the only project. */
export function workspaceFor(state: AppState): string | null {
  const thread = state.thread?.thread;
  if (thread?.worktree !== null && thread?.worktree !== undefined) return thread.worktree.path;
  if (thread?.projectId !== null && thread?.projectId !== undefined) {
    return state.shell.projects.find((project) => project.id === thread.projectId)?.path ?? null;
  }
  return state.shell.projects[0]?.path ?? null;
}
