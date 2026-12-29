import { TERMINAL_JOIN_LABEL, TERMINAL_JOIN_RISK, type Preferences } from "@chorus/core";

import type { ScreenHost } from "./types.js";

export interface PrefItem {
  readonly key: keyof Preferences;
  readonly label: string;
  readonly kind: "toggle" | "cycle";
  readonly choices?: readonly string[];
  /** What the owner should know before changing it. */
  readonly note?: string;
}

export const PREF_ITEMS: readonly PrefItem[] = [
  {
    key: "announcements",
    label: "announcements",
    kind: "cycle",
    choices: ["status", "status_and_messages", "everything"],
  },
  { key: "leanTeamAgents", label: "lean team agents", kind: "toggle" },
  { key: "startMcpWhenUsed", label: "MCP servers start when used", kind: "toggle" },
  { key: "grokBotEnabled", label: "GrokBot", kind: "toggle" },
  { key: "playbookMode", label: "playbook", kind: "cycle", choices: ["off", "suggest", "auto"] },
  { key: "boringSidebar", label: "boring sidebar", kind: "toggle" },
  { key: "workingSection", label: "working section", kind: "toggle" },
  { key: "theme", label: "theme", kind: "cycle", choices: ["system", "light", "dark"] },
  { key: "sendKey", label: "send key", kind: "cycle", choices: ["enter", "mod-enter"] },
  {
    key: "toolDisplay",
    label: "tool display",
    kind: "cycle",
    choices: ["all", "hide_successful", "hide_all", "zen"],
  },
  { key: "diffLayout", label: "diff layout", kind: "cycle", choices: ["unified", "split"] },
  { key: "diffHideWhitespace", label: "hide whitespace in diffs", kind: "toggle" },
  { key: "colorblindDiff", label: "colour-blind diff", kind: "toggle" },
  { key: "keepThreadsWithPr", label: "keep threads with a PR", kind: "toggle" },
  { key: "terminalJoin", label: TERMINAL_JOIN_LABEL, kind: "toggle", note: TERMINAL_JOIN_RISK },
];

/** The value a preference change should write when its row is activated. */
export function nextPreferenceValue(item: PrefItem, current: unknown): string | boolean {
  if (item.kind === "toggle") return !(current === true);
  const choices = item.choices ?? [];
  const index = choices.indexOf(String(current));
  return choices[(index + 1) % choices.length] ?? String(current);
}

/**
 * Writes the value after the one the owner looks at, and answers with the preferences as they are
 * then. When it was changed elsewhere since, nothing is written: they have not seen yet what they
 * would change.
 */
export async function changePreference(
  host: Pick<ScreenHost, "client" | "toast">,
  item: PrefItem,
  shown: Preferences,
): Promise<Preferences> {
  const preferences = await host.client.request("preferences.get", {});
  const current = preferences[item.key];
  if (current !== shown[item.key]) {
    host.toast("info", `${item.label} is ${String(current)} now. Enter changes it.`);
    return preferences;
  }
  const next = nextPreferenceValue(item, current);
  const changed = await host.client.request("preferences.update", { patch: { [item.key]: next } });
  host.toast("success", `${item.label}: ${String(next)}.`);
  return changed;
}
