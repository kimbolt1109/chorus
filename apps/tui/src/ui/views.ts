import {
  DOT_SPRITES,
  renderDotSpriteBraille,
  renderDotSpriteInline,
  type DotSpriteId,
  type DotSpriteState,
} from "@chorus/core";

import { createAnsiStyler, drawBox, truncateText, wrapText, type AnsiStyler } from "./ansi.js";
import {
  renderConnectorsView,
  renderCouncilView,
  renderTeamView,
  renderUsageView,
  type ViewRenderOptions,
} from "./orchestrationViews.js";
import { deriveApprovalItems } from "./projections.js";
import {
  formatTokensCompact,
  spriteForProfileId,
  spriteStateForThread,
  TUI_TABS,
  type TuiState,
} from "./viewState.js";

export type { ViewRenderOptions as RenderOptions };
export { renderConnectorsView, renderCouncilView, renderTeamView, renderUsageView };

const DEFAULT_WIDTH = 96;

function spriteBadge(id: DotSpriteId, spriteState: DotSpriteState, styler: AnsiStyler): string {
  return styler.fgHex(DOT_SPRITES[id].gradient[0], renderDotSpriteInline(id, spriteState));
}

function connectionBadge(state: TuiState["connection"], styler: AnsiStyler): string {
  switch (state) {
    case "open":
      return styler.fgHex("#34D399", "● connected");
    case "connecting":
    case "reconnecting":
      return styler.fgHex("#F59E0B", `◐ ${state}`);
    case "unauthorized":
      return styler.fgHex("#EF4444", "! unauthorized");
    case "closed":
    case "disconnected":
      return styler.fgHex("#9CA3AF", `○ ${state}`);
  }
}

/** Renders Uriel's 2-line Braille header, view tabs, and connection status. */
export function renderHeader(state: TuiState, options: ViewRenderOptions = {}): string {
  const noColor = options.noColor ?? state.noColor;
  const width = Math.max(60, options.width ?? DEFAULT_WIDTH);
  const styler = createAnsiStyler(noColor);
  const approvals = deriveApprovalItems(state);
  const urielState: DotSpriteState = approvals.length > 0 ? "needs_you" : "idle";
  const [topSprite, bottomSprite] = renderDotSpriteBraille("uriel", urielState);
  const spriteColor = DOT_SPRITES.uriel.gradient[1];

  const title = styler.bold("URIEL");
  const status = connectionBadge(state.connection, styler);
  const needsTag =
    approvals.length > 0
      ? styler.fgHex("#F59E0B", `Needs You: ${approvals.length}`)
      : styler.dim("All clear");

  const line1 = `${styler.fgHex(spriteColor, topSprite)}  ${title}  ${status}  ${needsTag}`;
  const sub = truncateText(
    `${state.serverUrl} · [c] Council/Fugu · [r] Refresh · [?] Help · [q] Quit`,
    width - 7,
  );
  const line2 = `${styler.fgHex(spriteColor, bottomSprite)}  ${styler.dim(sub)}`;

  const tabs = TUI_TABS.map((tab) => {
    const label = `[${tab.key}] ${tab.label}`;
    return tab.id === state.activeTab
      ? styler.bold(styler.inverse(` ${label} `))
      : styler.dim(label);
  }).join("  ");

  const divider = styler.dim("─".repeat(Math.min(width, 96)));
  return [line1, line2, tabs, divider].join("\n");
}

/** Renders the Today supervision screen: Needs You approvals, active threads, active teams. */
export function renderTodayView(state: TuiState, options: ViewRenderOptions = {}): string {
  const noColor = options.noColor ?? state.noColor;
  const width = Math.max(60, options.width ?? DEFAULT_WIDTH);
  const styler = createAnsiStyler(noColor);
  const approvals = deriveApprovalItems(state);

  const needsLines: string[] = [];
  if (approvals.length === 0) {
    needsLines.push(styler.dim("No pending approvals. Actions: [a] Allow  [d] Deny"));
  } else {
    approvals.forEach((item, index) => {
      const cursor = index === state.selectedIndex ? ">" : " ";
      const sprite = spriteBadge(item.sprite, "needs_you", styler);
      const row = `${cursor} ${sprite} ${styler.bold(item.title)} — ${item.detail}`;
      needsLines.push(truncateText(row, width - 6));
      if (item.kind !== "thread_request") return;
      const rowsOf = (text: string) => wrapText(text, width - 10).map((line) => `    ${line}`);
      needsLines.push(
        ...item.facts.warnings.flatMap(rowsOf).map((line) => styler.fgHex("#F59E0B", line)),
        ...item.facts.notes.flatMap(rowsOf).map((line) => styler.dim(line)),
      );
    });
    needsLines.push(styler.fgHex("#6093E8", "Actions: [a] Allow  [d] Deny  [j/k] Select"));
  }

  const threadLines =
    state.shell.threads.length === 0
      ? [styler.dim("No active threads.")]
      : state.shell.threads.slice(0, 8).map((thread) => {
          const spriteId = spriteForProfileId(thread.profileId, state.shell.providers);
          const sprite = spriteBadge(spriteId, spriteStateForThread(thread), styler);
          const label = thread.title || thread.id;
          return truncateText(
            `${sprite} ${label}  (${thread.status} · ${thread.model.model})`,
            width - 6,
          );
        });

  const teamLines =
    state.shell.teamRuns.length === 0
      ? [styler.dim("No active teams.")]
      : state.shell.teamRuns.slice(0, 6).map((run) => {
          const spriteId = spriteForProfileId(
            run.options.conductor.profileId,
            state.shell.providers,
          );
          const sprite = spriteBadge(spriteId, "idle", styler);
          const branch = run.integrationBranch ? ` · ${run.integrationBranch}` : "";
          return truncateText(`${sprite} [${run.status}] ${run.goal}${branch}`, width - 6);
        });

  return [
    drawBox(needsLines, { title: `Needs You (${approvals.length})`, width, noColor }),
    drawBox(threadLines, {
      title: `Active Threads (${state.shell.threads.length})`,
      width,
      noColor,
    }),
    drawBox(teamLines, { title: `Active Teams (${state.shell.teamRuns.length})`, width, noColor }),
  ].join("\n");
}

/** Renders the Threads list and selected thread detail pane. */
export function renderThreadsView(state: TuiState, options: ViewRenderOptions = {}): string {
  const noColor = options.noColor ?? state.noColor;
  const width = Math.max(60, options.width ?? DEFAULT_WIDTH);
  const styler = createAnsiStyler(noColor);
  const threads = state.shell.threads;

  if (threads.length === 0) {
    return drawBox([styler.dim("No threads yet.")], { title: "Threads", width, noColor });
  }

  const clamped = Math.max(0, Math.min(state.selectedIndex, threads.length - 1));
  const listLines = threads.slice(0, 12).map((thread, index) => {
    const cursor = index === clamped ? ">" : " ";
    const spriteId = spriteForProfileId(thread.profileId, state.shell.providers);
    const sprite = spriteBadge(spriteId, spriteStateForThread(thread), styler);
    const title = thread.title || thread.id;
    return truncateText(
      `${cursor} ${sprite} [${thread.status}] ${title} · ${thread.model.model}`,
      width - 6,
    );
  });

  const selected = threads[clamped]!;
  const detailSnap = state.threadsById[selected.id];
  const detailLines: string[] = [
    `Title: ${selected.title || selected.id}`,
    `Profile: ${selected.profileId} · Model: ${selected.model.model} · Mode: ${selected.mode}`,
    `Status: ${selected.status} · Worktree: ${selected.worktree?.branch ?? "project"}`,
  ];
  if (selected.tokens !== null) {
    detailLines.push(
      `Tokens: ${formatTokensCompact(selected.tokens.inputTokens)} in / ${formatTokensCompact(selected.tokens.outputTokens)} out`,
    );
  }
  if (detailSnap !== undefined) {
    for (const entry of detailSnap.items.slice(-4)) {
      if (entry.item.type === "assistant_message" || entry.item.type === "user_message") {
        detailLines.push(
          truncateText(
            `${entry.item.type === "user_message" ? "You" : "Agent"}: ${entry.item.text}`,
            width - 6,
          ),
        );
      } else {
        detailLines.push(truncateText(`[${entry.item.type}] ${entry.item.id}`, width - 6));
      }
    }
  }

  return [
    drawBox(listLines, { title: `Threads (${threads.length})`, width, noColor }),
    drawBox(detailLines, { title: "Selected Thread", width, noColor }),
  ].join("\n");
}

/** Renders the `?` keyboard shortcut help overlay. */
export function renderHelpOverlay(options: ViewRenderOptions = {}): string {
  const noColor = options.noColor ?? false;
  const width = Math.max(60, options.width ?? DEFAULT_WIDTH);
  const lines = [
    "[1]-[6]      Switch views (Today, Threads, Council/Fugu, Team, Connectors, Usage)",
    "[j] / [Down] Move selection down",
    "[k] / [Up]   Move selection up",
    "[a]          Allow selected Needs You approval / plan / gate",
    "[d]          Deny selected Needs You approval / plan / gate",
    "[c]          Ask a quick Council / Sakana Fugu question",
    "[Enter]      Attach selected external TUI (on Connectors tab)",
    "[r]          Refresh server health, usage & provider quotas",
    "[?] / [Esc]  Toggle or close this help overlay",
    "[q] / Ctrl+C Quit Uriel TUI",
  ];
  return drawBox(lines, { title: "Uriel Keyboard Help (?)", width, noColor, borderHex: "#FDE68A" });
}

/** Renders the complete deterministic screen frame for the current TUI state. */
export function renderScreen(state: TuiState, options: ViewRenderOptions = {}): string {
  const noColor = options.noColor ?? state.noColor;
  const width = Math.max(60, options.width ?? DEFAULT_WIDTH);
  const styler = createAnsiStyler(noColor);
  const header = renderHeader(state, { width, noColor });

  let body: string;
  if (state.helpOpen) {
    body = renderHelpOverlay({ width, noColor });
  } else {
    switch (state.activeTab) {
      case "today":
        body = renderTodayView(state, { width, noColor });
        break;
      case "threads":
        body = renderThreadsView(state, { width, noColor });
        break;
      case "council":
        body = renderCouncilView(state, { width, noColor });
        break;
      case "team":
        body = renderTeamView(state, { width, noColor });
        break;
      case "connectors":
        body = renderConnectorsView(state, { width, noColor });
        break;
      case "usage":
        body = renderUsageView(state, { width, noColor });
        break;
    }
  }

  const parts = [header, body];
  if (state.promptMode) {
    parts.push(
      drawBox([`Fugu> ${state.promptDraft}_`, styler.dim("[Enter] Submit  [Esc] Cancel")], {
        title: "Quick Council / Sakana Fugu Prompt",
        width,
        noColor,
      }),
    );
  }
  if (state.errorMessage !== null) {
    parts.push(styler.fgHex("#EF4444", `Error: ${state.errorMessage}`));
  } else if (state.statusMessage !== null) {
    parts.push(styler.dim(state.statusMessage));
  }
  return parts.join("\n");
}
