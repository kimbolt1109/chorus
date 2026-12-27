import type { Command, KeyStroke } from "@/app/keymap.js";
import type { AppState } from "@/app/state.js";
import {
  detailHeight,
  detailWidth,
  panelRows,
  renderPanel,
  type PanelRow,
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
  /** The row `onSelect` was last told of. */
  let announcedId: string | null = null;
  let isOpen = false;
  /** Counts the loads, so only the latest one of an open section is shown. */
  let loads = 0;

  function sections(): readonly PanelSection[] {
    if (data === null) return [];
    return spec.sections(host, data);
  }

  function select(rows: readonly PanelRow[], at: number): void {
    index = Math.max(0, Math.min(at, rows.length - 1));
    selectedId = rows[index]?.id ?? null;
    if (data === null || selectedId === announcedId) return;
    announcedId = selectedId;
    spec.onSelect?.(host, data, selectedId);
  }

  /** The rows as they are now, with the selected one found again: they change while they are shown. */
  function followRows(): readonly PanelRow[] {
    if (data === null) return [];
    const rows = panelRows(sections());
    const kept = rows.findIndex(({ id }) => id === selectedId);
    select(rows, kept >= 0 ? kept : index);
    return rows;
  }

  async function refresh(): Promise<void> {
    loads += 1;
    const load = loads;
    loading = true;
    error = null;
    try {
      const loaded = await spec.load(host);
      if (load !== loads) return;
      data = loaded;
      followRows();
    } catch (caught) {
      if (load === loads) error = caught instanceof Error ? caught.message : String(caught);
    } finally {
      if (load === loads) loading = false;
    }
  }

  /** After something that took a while: a section the owner has left must not follow its rows. */
  async function reload(): Promise<void> {
    if (isOpen) await refresh();
  }

  return {
    id: spec.id,
    title: spec.title,
    help: spec.help,

    async enter() {
      isOpen = true;
      await refresh();
    },

    reload,

    leave() {
      isOpen = false;
      loads += 1;
      data = null;
      announcedId = null;
    },

    view(width: number, height: number): string[] {
      followRows();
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
      const wantedId = selectedId;
      const rows = followRows();
      if (command.kind !== "move" && wantedId !== null && wantedId !== selectedId) {
        // The key was meant for a row that is gone, not for the one that took its place.
        host.repaint();
        return true;
      }
      if (data !== null && spec.extra !== undefined) {
        const handled = await spec.extra(host, data, command, key, selectedId);
        if (handled === "refresh") {
          await reload();
          return true;
        }
        if (handled) return true;
      }
      if (command.kind === "move") {
        select(rows, index + command.delta);
        return true;
      }
      if (command.kind === "scroll") {
        select(rows, index + Math.abs(command.delta));
        return true;
      }
      const actions = spec.actions ?? [];
      if (isChar(key, "r") && (data === null || !actions.some((action) => action.key === "r"))) {
        await refresh();
        return true;
      }
      if (data === null) return true;
      const runKey =
        command.kind === "open"
          ? "enter"
          : key.ctrl === true || key.meta === true
            ? null
            : (key.sequence ?? "").toLowerCase();
      if (runKey === null) return false;
      const action = actions.find((candidate) => candidate.key === runKey);
      if (action === undefined) return false;
      const result = await action.run(host, data, selectedId);
      if (result === "refresh") await reload();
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
