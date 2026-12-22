import { truncateText, wrapText } from "@/ui/ansi.js";
import { renderFlame } from "@/ui/flame.js";
import { gradientMeter } from "@/ui/gradient.js";
import { band, splitRow } from "@/ui/rows.js";
import { voiceColor, type Theme } from "@/ui/theme.js";
import { threadBusy, type AppState } from "@/app/state.js";

export interface SidebarOptions {
  readonly width: number;
  readonly theme: Theme;
  /** Rows available. */
  readonly height: number;
  /** Seconds, for the small flame that burns while a turn runs. */
  readonly time: number;
}

const FLAME_ROWS = 6;

function heading(text: string, options: SidebarOptions): string {
  const { styler, palette } = options.theme;
  return styler.bold(styler.fgHex(palette.accent, text));
}

/** Context usage of the open thread: the number that decides when to start a new one. */
function contextSection(state: AppState, options: SidebarOptions, width: number): string[] {
  const { styler, palette } = options.theme;
  const tokens = state.thread?.thread.tokens ?? null;
  if (tokens === null) return [];
  const used = tokens.contextTokens ?? tokens.inputTokens + tokens.outputTokens;
  if (used <= 0) return [];
  const lines = [heading("Context", options)];
  const window = tokens.contextWindow ?? 0;
  if (window > 0) {
    lines.push(
      gradientMeter(
        styler,
        used / window,
        width,
        [palette.accent, palette.flameLow],
        palette.border,
      ),
      splitRow(
        styler.dim(`${used.toLocaleString("en-US")} tokens`),
        `${Math.round((used / window) * 100)}% used`,
        width,
      ),
    );
  } else {
    lines.push(styler.dim(`${used.toLocaleString("en-US")} tokens`));
  }
  const cached = tokens.cachedInputTokens ?? 0;
  if (cached > 0 && tokens.inputTokens > 0) {
    lines.push(styler.dim(`${((cached / tokens.inputTokens) * 100).toFixed(1)}% cached`));
  }
  return [...lines, ""];
}

/** The installed coding tools, each in its own colour, saying only what needs saying. */
function toolsSection(state: AppState, options: SidebarOptions, width: number): string[] {
  const { styler, palette } = options.theme;
  const entries = state.shell.providers.filter(
    (entry) => entry.profile.enabled && entry.status?.installed === true,
  );
  if (entries.length === 0) return [];
  const rows = entries.map((entry) => {
    const ready = entry.status?.signedIn !== "no";
    const voice = voiceColor(`${entry.profile.kind} ${entry.profile.label}`);
    const dot = styler.fgHex(ready ? voice : palette.dim, ready ? "●" : "○");
    const label = ready ? entry.profile.label : styler.dim(entry.profile.label);
    return splitRow(
      `${dot} ${label}`,
      ready ? styler.fgHex(palette.dim, "ready") : styler.fgHex(palette.warn, "sign in"),
      width,
    );
  });
  return [heading("Tools", options), ...rows, ""];
}

function workingSection(state: AppState, options: SidebarOptions, width: number): string[] {
  const { styler, palette } = options.theme;
  const active = state.shell.threads.filter(
    (thread) => !thread.archived && ["running", "waiting", "starting"].includes(thread.status),
  );
  if (active.length === 0) return [];
  const rows = active.slice(0, 8).map((thread) => {
    const waiting = thread.status === "waiting";
    return splitRow(
      `${styler.fgHex(waiting ? palette.warn : palette.ok, "●")} ${truncateText(thread.title || "Untitled", width - 14)}`,
      waiting ? styler.fgHex(palette.warn, "needs you") : styler.fgHex(palette.dim, "running"),
      width,
    );
  });
  if (active.length > 8) rows.push(styler.dim(`… ${active.length - 8} more`));
  return [heading("Working", options), ...rows, ""];
}

/**
 * The information panel on the right of a session: what this thread is, how full its context is,
 * which tools are ready and what else is running. While the thread works, Uriel's flame burns at the
 * foot of the panel. Rows fill exactly `width` by `height`.
 */
export function renderSidebar(state: AppState, options: SidebarOptions): string[] {
  const { styler, palette } = options.theme;
  const width = Math.max(12, options.width);
  const height = Math.max(1, options.height);
  const inner = width - 4;
  const thread = state.thread?.thread ?? null;

  const content: string[] = [""];
  if (thread !== null) {
    content.push(
      ...wrapText(thread.title || "Untitled", inner)
        .slice(0, 2)
        .map((line) => styler.bold(line)),
      "",
    );
  }
  content.push(
    ...contextSection(state, options, inner),
    ...toolsSection(state, options, inner),
    ...workingSection(state, options, inner),
  );

  const footer = styler.fgHex(
    palette.dim,
    `${state.shell.threads.filter((candidate) => !candidate.archived).length} sessions   ctrl+b hides this`,
  );
  const room = height - content.length - 2;
  const lit = threadBusy(state) && room > FLAME_ROWS + 1;
  const flame = lit
    ? renderFlame({
        theme: options.theme,
        width: inner,
        rows: FLAME_ROWS,
        time: options.time,
        backdrop: palette.raised,
      })
    : [];
  while (content.length < height - 2 - flame.length) content.push("");
  const rows = [...content.slice(0, Math.max(0, height - 2 - flame.length)), ...flame, "", footer];
  return rows.slice(0, height).map((row) => band(styler, palette.raised, `  ${row}`, width));
}
