import {
  DOT_SPRITES,
  parseCouncilDecisionBlock,
  decidedRound,
  describeRanking,
  renderDotSpriteBraille,
  renderDotSpriteInline,
  resolveDotSpriteId,
  scoreCouncilVoices,
  type Council,
  type DotSpriteId,
  type DotSpriteState,
  type TeamTask,
} from "@chorus/core";

import {
  createAnsiStyler,
  drawBox,
  renderMeterBar,
  truncateText,
  visibleWidth,
  wrapText,
  type AnsiStyler,
} from "./ansi.js";
import { deriveConnectorList, deriveTeamLayers, isGrokBotOff } from "./projections.js";
import {
  formatTokensCompact,
  formatUsdCompact,
  labelForUsageSource,
  spriteForProfileId,
  spriteForUsageSource,
  spriteStateForCouncilSeat,
  type TuiState,
} from "./viewState.js";

export interface ViewRenderOptions {
  readonly width?: number;
  readonly noColor?: boolean;
}

const DEFAULT_WIDTH = 96;

function spriteBadge(id: DotSpriteId, spriteState: DotSpriteState, styler: AnsiStyler): string {
  return styler.fgHex(DOT_SPRITES[id].gradient[0], renderDotSpriteInline(id, spriteState));
}

function wrapPipelineStages(stages: readonly string[], maxWidth: number): string[] {
  const joined = stages.join(" -> ");
  if (visibleWidth(joined) <= maxWidth) return [joined];
  const rows: string[] = [];
  let current = "";
  for (let i = 0; i < stages.length; i++) {
    const token = i < stages.length - 1 ? `${stages[i]!} ->` : stages[i]!;
    const candidate = current === "" ? token : `${current} ${token}`;
    if (current !== "" && visibleWidth(candidate) > maxWidth) {
      rows.push(current);
      current = token;
    } else {
      current = candidate;
    }
  }
  if (current !== "") rows.push(current);
  return rows;
}

function councilStageLines(
  council: Council | null,
  hasCompletion: boolean,
  maxWidth: number,
): string[] {
  const voiceLabels =
    council !== null
      ? council.seats
          .filter((s) => s.role === "voice")
          .map((s) => s.label)
          .join("/")
      : "A/B/C";
  const voicesLabel = `Voices ${voiceLabels || "A/B/C"}`;

  if (council === null) {
    const mark = hasCompletion ? "✓" : " ";
    return wrapPipelineStages(
      [
        `[${mark}] Decompose`,
        `[${mark}] ${voicesLabel}`,
        `[${mark}] Blind Cross-Check`,
        `[${mark}] Verifier`,
        `[${mark}] Chair Decision`,
      ],
      maxWidth,
    );
  }

  const order = ["decomposing", "answering", "cross_checking", "verifying", "deciding", "decided"];
  const idx = order.indexOf(council.status);
  const badge = (stepIndex: number, doneWhen: boolean): string => {
    if (doneWhen || idx > stepIndex) return "✓";
    if (idx === stepIndex) return "●";
    return " ";
  };

  return wrapPipelineStages(
    [
      `[${badge(0, council.plan !== null)}] Decompose`,
      `[${badge(1, council.answers.length > 0)}] ${voicesLabel}`,
      `[${badge(2, council.critiques.length > 0)}] Blind Cross-Check`,
      `[${badge(3, council.verifications.length > 0)}] Verifier`,
      `[${badge(4, council.decision !== null || council.status === "decided")}] Chair Decision`,
    ],
    maxWidth,
  );
}

/** Renders the Sakana Fugu / Council pipeline, anonymous voices, agreement, and dissent. */
export function renderCouncilView(state: TuiState, options: ViewRenderOptions = {}): string {
  const noColor = options.noColor ?? state.noColor;
  const width = Math.max(60, options.width ?? DEFAULT_WIDTH);
  const styler = createAnsiStyler(noColor);
  const council = state.council;
  const lines: string[] = [...councilStageLines(council, state.lastCompletion !== null, width - 6)];

  if (council !== null) {
    lines.push(
      truncateText(
        `Question (${council.format}, round ${council.round}): ${council.question}`,
        width - 6,
      ),
    );
    if (council.plan !== null) {
      lines.push(truncateText(`Plan: ${council.plan.summary}`, width - 6));
    }

    // A decided council is shown as of the round its chair read, not as of a later one.
    const decided = decidedRound(council);
    const shownRound = decided ?? council.round;
    lines.push(styler.bold("Voices & Seats:"));
    for (const seat of council.seats) {
      const spriteId = resolveDotSpriteId(seat.model.profileId, null, seat.model.profileId);
      const sprite = spriteBadge(spriteId, spriteStateForCouncilSeat(seat.status), styler);
      const answer = council.answers.find(
        (a) => a.seatId === seat.seatId && a.round === shownRound,
      );
      const lensText = seat.lens ? ` (${seat.lens})` : "";
      const posText = answer !== undefined ? ` — ${answer.block.position}` : ` [${seat.status}]`;
      lines.push(
        truncateText(
          `${sprite} ${seat.label} [${seat.role}] ${seat.model.profileId}/${seat.model.model}${lensText}${posText}`,
          width - 6,
        ),
      );
    }

    const ranking = describeRanking(scoreCouncilVoices(council, shownRound));
    if (ranking !== null) lines.push(`Cross-Check Ranking: ${ranking}`);

    const verdict =
      decided === null
        ? council.verifications.at(-1)
        : council.verifications.find((entry) => entry.round === decided);
    if (verdict !== undefined) {
      lines.push(
        `Verifier: ${verdict.block.passed ? "PASS" : "FAIL"} (${verdict.block.score}/100)`,
      );
    }

    if (council.decision !== null) {
      const dec = council.decision.block;
      lines.push(
        styler.bold(`Chair Decision · Agreement: ${dec.agreement} · Confidence: ${dec.confidence}`),
      );
      for (const wrapped of wrapText(dec.recommendation, width - 8)) {
        lines.push(`  ${wrapped}`);
      }
      if (dec.dissent.length > 0) {
        lines.push(styler.fgHex("#F59E0B", "Dissent:"));
        for (const item of dec.dissent) {
          const seat = council.seats.find((s) => s.label === item.label);
          const dSpriteId = seat
            ? resolveDotSpriteId(seat.model.profileId, null, seat.model.profileId)
            : "uriel";
          lines.push(
            truncateText(
              `  ${spriteBadge(dSpriteId, "idle", styler)} ${item.label}: ${item.point}`,
              width - 6,
            ),
          );
        }
      }
    }
  } else if (state.lastCompletion !== null) {
    const { prompt, format, response } = state.lastCompletion;
    const meta = response.uriel_meta;
    lines.push(truncateText(`Prompt (${format}): ${prompt}`, width - 6));
    if (meta !== undefined) {
      lines.push(
        `Agreement: ${meta.agreement ?? "n/a"} · Confidence: ${meta.confidence ?? "n/a"} · Voices: ${meta.voicesParticipated} · Verified: ${meta.verificationPassed === null ? "n/a" : meta.verificationPassed ? "yes" : "no"}`,
      );
    }
    const content = response.choices[0]?.message.content ?? "";
    const parsedDecision = parseCouncilDecisionBlock(content);
    if (parsedDecision.ok) {
      lines.push(`Recommendation: ${parsedDecision.data.recommendation}`);
      lines.push(`Agreement: ${parsedDecision.data.agreement}`);
      for (const d of parsedDecision.data.dissent) {
        lines.push(truncateText(`Dissent (${d.label}): ${d.point}`, width - 6));
      }
    } else {
      for (const wrapped of wrapText(content, width - 8).slice(0, 8)) {
        lines.push(`  ${wrapped}`);
      }
    }
  } else {
    lines.push(styler.dim("No council run yet. Press [c] to ask a Council / Fugu question."));
  }

  return drawBox(lines, { title: "Council / Sakana Fugu", width, noColor });
}

/** Renders the GrokBot 4-layer orchestration view (Chief / Specialist / Runtime / Connector) and tasks. */
export function renderTeamView(state: TuiState, options: ViewRenderOptions = {}): string {
  const noColor = options.noColor ?? state.noColor;
  const width = Math.max(60, options.width ?? DEFAULT_WIDTH);
  const styler = createAnsiStyler(noColor);
  const layers = deriveTeamLayers(state);

  const layerLines = isGrokBotOff(state)
    ? [styler.dim("GrokBot is off. Turn it on in Settings to see the four layers at work.")]
    : layers.map((layer) => {
        const mark = layer.healthy ? styler.fgHex("#34D399", "●") : styler.fgHex("#EF4444", "!");
        return truncateText(
          `${mark} ${styler.bold(layer.label)} (${layer.activeCount} active) — ${layer.detail}`,
          width - 6,
        );
      });

  const activeRun = state.shell.teamRuns[0];
  const tasks = activeRun !== undefined ? (state.teamsById[activeRun.id]?.tasks ?? []) : [];
  const taskLines: string[] = [];

  if (activeRun !== undefined) {
    const condSprite = spriteBadge(
      spriteForProfileId(activeRun.options.conductor.profileId, state.shell.providers),
      "idle",
      styler,
    );
    taskLines.push(
      truncateText(`${condSprite} Goal: ${activeRun.goal} [${activeRun.status}]`, width - 6),
    );
  }
  if (tasks.length === 0) {
    taskLines.push(styler.dim("No team tasks queued."));
  } else {
    tasks.slice(0, 10).forEach((task, index) => {
      const cursor = index === state.selectedIndex ? ">" : " ";
      const spriteId =
        task.assignee !== null
          ? spriteForProfileId(task.assignee.profileId, state.shell.providers)
          : "uriel";
      const sprite = spriteBadge(
        spriteId,
        task.status === "escalated" ? "needs_you" : "idle",
        styler,
      );
      const esc = task.escalation ? ` · Needs you: ${task.escalation}` : waitNote(task);
      taskLines.push(
        truncateText(`${cursor} ${sprite} [${task.status}] ${task.planned.title}${esc}`, width - 6),
      );
    });
  }

  return [
    drawBox(layerLines, { title: "Team / GrokBot 4-Layer Orchestration", width, noColor }),
    drawBox(taskLines, { title: `Tasks (${tasks.length})`, width, noColor }),
  ].join("\n");
}

/** What a task waits for that nobody has to do anything about. */
function waitNote({ outage, parked }: TeamTask): string {
  if (outage !== undefined) {
    return ` · ${outage.profileId} does not answer, next try ${localTime(outage.nextTryAt)}`;
  }
  if (parked === undefined) return "";
  return ` · Waits for ${parked.profileId}, opens ${localTime(parked.opensAt)}`;
}

function localTime(iso: string): string {
  const at = new Date(iso);
  const time = at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  if (at.toDateString() === new Date().toDateString()) return `at ${time}`;
  return `${at.toLocaleDateString("en-GB", { day: "numeric", month: "short" })}, ${time}`;
}

/** Renders connected TUI bridges with dot sprites and the `[Enter] Attach TUI` action. */
export function renderConnectorsView(state: TuiState, options: ViewRenderOptions = {}): string {
  const noColor = options.noColor ?? state.noColor;
  const width = Math.max(60, options.width ?? DEFAULT_WIDTH);
  const styler = createAnsiStyler(noColor);
  const connectors = deriveConnectorList(state.shell.providers);
  const clamped = Math.max(0, Math.min(state.selectedIndex, Math.max(0, connectors.length - 1)));

  const lines = connectors.map((connector, index) => {
    const cursor = index === clamped ? ">" : " ";
    const sprite = spriteBadge(connector.sprite, connector.installed ? "done" : "idle", styler);
    const action = index === clamped && connector.command !== null ? "  [Enter] Attach TUI" : "";
    return truncateText(
      `${cursor} ${sprite} ${styler.bold(connector.label)} — ${connector.detail}${action}`,
      width - 6,
    );
  });

  const selected = connectors[clamped];
  if (selected !== undefined) {
    const [top, bottom] = renderDotSpriteBraille(
      selected.sprite,
      selected.installed ? "done" : "idle",
    );
    const cmdText = selected.command
      ? `${selected.command} ${selected.args.join(" ")}`.trim()
      : "Not configured";
    lines.push(styler.dim("─".repeat(Math.max(10, width - 8))));
    lines.push(`${top}  Selected: ${selected.label} · Command: ${cmdText}`);
    lines.push(`${bottom}  [Enter] Attach TUI`);
  }

  return drawBox(lines, { title: "Connectors (External TUIs)", width, noColor });
}

/** Renders cross-tool usage totals, API-equivalent value, and provider quota bars. */
export function renderUsageView(state: TuiState, options: ViewRenderOptions = {}): string {
  const noColor = options.noColor ?? state.noColor;
  const width = Math.max(60, options.width ?? DEFAULT_WIDTH);
  const styler = createAnsiStyler(noColor);

  const summaryLines: string[] = [];
  if (state.usageSummary !== null) {
    const { totals, bySource } = state.usageSummary;
    summaryLines.push(
      `Total Tokens: ${formatTokensCompact(totals.totalTokens)} (${formatTokensCompact(totals.inputTokens)} in / ${formatTokensCompact(totals.outputTokens)} out) · API-equivalent value: ${formatUsdCompact(totals.valueUsd)}`,
    );
    summaryLines.push(
      `Sessions: ${totals.sessions} · Active days: ${totals.activeDays} · Through Uriel: ${formatTokensCompact(totals.viaChorus.totalTokens)}`,
    );
    for (const row of bySource) {
      const sprite = spriteBadge(spriteForUsageSource(row.source), "idle", styler);
      summaryLines.push(
        truncateText(
          `${sprite} ${labelForUsageSource(row.source)}: ${formatTokensCompact(row.amounts.totalTokens)} · ${formatUsdCompact(row.amounts.valueUsd)} (${row.sessions} sessions)`,
          width - 6,
        ),
      );
    }
  } else if (state.usageHistory !== null) {
    const h = state.usageHistory;
    summaryLines.push(
      `Total Tokens (${h.range}): ${formatTokensCompact(h.totalInputTokens + h.totalOutputTokens)} (${formatTokensCompact(h.totalInputTokens)} in / ${formatTokensCompact(h.totalOutputTokens)} out)`,
    );
    summaryLines.push(
      `API-equivalent value: ${formatUsdCompact(h.estimatedCostUsd)} · Turns: ${h.totalTurns} · Cache hit: ${Math.round(h.cacheHitRate * 100)}%`,
    );
    for (const row of h.byModel.slice(0, 8)) {
      const sprite = spriteBadge(
        spriteForProfileId(row.profileId, state.shell.providers),
        "idle",
        styler,
      );
      summaryLines.push(
        truncateText(
          `${sprite} ${row.profileId}/${row.model}: ${formatTokensCompact(row.inputTokens + row.outputTokens)} · ${formatUsdCompact(row.estimatedCostUsd)}`,
          width - 6,
        ),
      );
    }
  } else {
    summaryLines.push(styler.dim("No usage metrics loaded yet. Press [r] to refresh."));
  }

  const limitLines: string[] = [];
  for (const provider of state.shell.providers) {
    if (provider.quota === null || provider.quota.windows.length === 0) continue;
    const sprite = spriteBadge(
      spriteForProfileId(provider.profile.id, state.shell.providers),
      "idle",
      styler,
    );
    for (const win of provider.quota.windows) {
      const bar = renderMeterBar(win.usedPercent, 14, noColor);
      limitLines.push(
        truncateText(`${sprite} ${provider.profile.label} (${win.label}) ${bar}`, width - 6),
      );
    }
  }
  if (limitLines.length === 0) {
    limitLines.push(styler.dim("No quota windows reported yet."));
  }

  return [
    drawBox(summaryLines, {
      title: "Usage Summary (Cross-Tool Tokens & API Value)",
      width,
      noColor,
    }),
    drawBox(limitLines, { title: "Provider Limits", width, noColor }),
  ].join("\n");
}
