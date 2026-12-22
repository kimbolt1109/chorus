import {
  DOT_SPRITES,
  parseCouncilDecisionBlock,
  renderDotSpriteBraille,
  renderDotSpriteInline,
  type CouncilFormat,
  type OpenAiChatResponse,
  type OpenAiModelDescriptor,
  type ProviderEntry,
} from "@chorus/core";

import type { HealthStatus } from "@/client/urielClient.js";
import { createAnsiStyler, drawBox } from "@/ui/ansi.js";
import { deriveConnectorList } from "@/ui/projections.js";
import { spriteForProfileId } from "@/ui/viewState.js";

/** Concise CLI usage guide shown for `--help` and usage errors. */
export function formatUsageGuide(): string {
  return [
    "Uriel — Multi-Agent Orchestrator & Sakana Fugu Council CLI",
    "",
    "Usage:",
    "  uriel                             Start a new thread in the current folder (starts a server if needed)",
    "  uriel --continue, -c              Reopen the most recent thread in the current folder",
    "  uriel --resume, -r [id]           Pick a thread in this folder, or open one by id or unique prefix",
    "  uriel dashboard                   Open the six-tab supervision dashboard",
    "  uriel status                      Show Uriel banner, server health & providers",
    "  uriel fugu <prompt>               Run Sakana Fugu multi-agent synthesis",
    "  uriel council <prompt> [options]  Run Council (--format quick_poll|council|debate|fugu, --group <id>)",
    "  uriel attach <tool> [-- args...]  Attach TUI (opencode|claude|codex|qwen|hermes)",
    "  uriel --help                      Show this usage guide",
    "",
    "Options:",
    "  -c, --continue       Open the newest thread of the folder uriel runs in",
    "  -r, --resume [id]    Open the thread picker for this folder, or the thread with that id",
    "  --url <http://...>   Use a running server (APP_URIEL_URL / APP_SERVER_URL)",
    "  --token <token>      Override APP_SESSION_TOKEN",
    "  --no-start           Never start a server; connect to one that is running",
    "  --no-color           Disable ANSI colors",
  ].join("\n");
}

/** Formats Uriel Braille banner, server health, and connected providers. */
export function formatStatusOutput(input: {
  readonly serverUrl: string;
  readonly health: HealthStatus | null;
  readonly healthError?: string;
  readonly providers: readonly ProviderEntry[];
  readonly models: readonly OpenAiModelDescriptor[];
  readonly noColor: boolean;
}): string {
  const styler = createAnsiStyler(input.noColor);
  const [top, bottom] = renderDotSpriteBraille("uriel", input.health?.ok ? "done" : "idle");
  const color = DOT_SPRITES.uriel.gradient[1];
  const healthText =
    input.health !== null
      ? `healthy (protocol v${input.health.protocol ?? 1})`
      : `unreachable (${input.healthError ?? "offline"})`;

  const lines: string[] = [
    `${styler.fgHex(color, top)}  ${styler.bold("URIEL")} · ${input.serverUrl}`,
    `${styler.fgHex(color, bottom)}  Server: ${healthText}`,
    "",
    styler.bold("Connected Providers:"),
  ];

  if (input.providers.length > 0) {
    for (const entry of input.providers) {
      const spriteId = spriteForProfileId(entry.profile.id, input.providers);
      const glyph = styler.fgHex(
        DOT_SPRITES[spriteId].gradient[0],
        renderDotSpriteInline(spriteId),
      );
      const stateText = !entry.profile.enabled
        ? "disabled"
        : entry.status === null
          ? "configured"
          : entry.status.installed
            ? `installed (${entry.status.version ?? "?"}) auth:${entry.status.signedIn}`
            : "not installed";
      lines.push(`  ${glyph} ${entry.profile.label} — ${stateText}`);
    }
  } else {
    for (const connector of deriveConnectorList([])) {
      const glyph = styler.fgHex(
        DOT_SPRITES[connector.sprite].gradient[0],
        renderDotSpriteInline(connector.sprite),
      );
      lines.push(`  ${glyph} ${connector.label} — ${connector.detail}`);
    }
  }

  if (input.models.length > 0) {
    lines.push("", styler.bold("OpenAI / Fugu Gateway Models:"));
    for (const model of input.models) {
      lines.push(`  - ${model.id}${model.description ? ` (${model.description})` : ""}`);
    }
  }

  return lines.join("\n");
}

/** Formats a `/v1/chat/completions` council/Fugu decision with agreement & dissent. */
export function formatCouncilOutput(
  response: OpenAiChatResponse,
  format: CouncilFormat,
  noColor: boolean,
): string {
  const styler = createAnsiStyler(noColor);
  const sprite = styler.fgHex(
    DOT_SPRITES.uriel.gradient[1],
    renderDotSpriteInline("uriel", "done"),
  );
  const content = response.choices[0]?.message.content ?? "";
  const parsedDecision = parseCouncilDecisionBlock(content);
  const meta = response.uriel_meta;

  const lines: string[] = [
    `${sprite} ${styler.bold(`Uriel (${format})`)} · model: ${response.model}`,
  ];
  if (meta !== undefined) {
    lines.push(
      `Agreement: ${meta.agreement ?? "n/a"} · Confidence: ${meta.confidence ?? "n/a"} · Voices: ${meta.voicesParticipated} · Verified: ${meta.verificationPassed === null ? "n/a" : meta.verificationPassed ? "yes" : "no"}`,
    );
  }

  if (parsedDecision.ok) {
    const dec = parsedDecision.data;
    lines.push("", `Decision: ${dec.recommendation}`);
    lines.push(`Agreement: ${dec.agreement} · Confidence: ${dec.confidence}`);
    if (dec.reasons.length > 0) {
      lines.push("Reasons:");
      for (const reason of dec.reasons) lines.push(`  - ${reason}`);
    }
    if (dec.dissent.length > 0) {
      lines.push("Dissent:");
      for (const d of dec.dissent) lines.push(`  - [${d.label}] ${d.point}`);
    }
  } else {
    lines.push("", content);
  }

  return drawBox(lines, { title: "Council Decision", noColor });
}
