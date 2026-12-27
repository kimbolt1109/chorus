import {
  AttachmentSchema,
  type Attachment,
  type Effort,
  type ModelSelection,
  type PermissionMode,
  type ProviderEntry,
  type TokenUsage,
} from "@chorus/core";

import { badgeForProfile } from "@/ui/display/ProviderBadge";
import type { IconName } from "@/ui/icons/Icon";

export type SlashCommandId =
  | "plan"
  | "ask"
  | "edits"
  | "full"
  | "light"
  | "fork"
  | "clear"
  | "diff"
  | "terminal"
  | "usage-limits";

export interface SlashCommand {
  id: SlashCommandId;
  name: string;
  description: string;
  icon: IconName;
  mode?: PermissionMode;
}

export const SLASH_COMMANDS: readonly SlashCommand[] = [
  {
    id: "plan",
    name: "/plan",
    description: "Switch to Plan mode (read-only)",
    icon: "shield",
    mode: "plan",
  },
  {
    id: "ask",
    name: "/ask",
    description: "Ask before edits and commands",
    icon: "shield",
    mode: "ask",
  },
  {
    id: "edits",
    name: "/edits",
    description: "Allow file edits, ask for commands",
    icon: "edit",
    mode: "edits",
  },
  {
    id: "full",
    name: "/full",
    description: "Full autonomy without prompts",
    icon: "shield",
    mode: "full",
  },
  {
    id: "light",
    name: "/light",
    description: "Leave your own setup out of this thread, or bring it back",
    icon: "sliders",
  },
  { id: "fork", name: "/fork", description: "Fork this thread into a new copy", icon: "git-fork" },
  { id: "clear", name: "/clear", description: "Clear draft text and attachments", icon: "x" },
  { id: "diff", name: "/diff", description: "Open the Diff panel", icon: "branch" },
  { id: "terminal", name: "/terminal", description: "Open the Terminal panel", icon: "terminal" },
  {
    id: "usage-limits",
    name: "/usage-limits",
    description: "Show this provider's quota windows here",
    icon: "clock",
  },
];

export interface ComposerTrigger {
  kind: "mention" | "slash";
  query: string;
  start: number;
  end: number;
}

export function detectComposerTrigger(text: string, caret: number): ComposerTrigger | null {
  const before = text.slice(0, caret);
  const slashMatch = /^\/([^\s]*)$/.exec(before);
  if (slashMatch !== null) {
    return { kind: "slash", query: slashMatch[1] ?? "", start: 0, end: caret };
  }
  const mentionMatch = /(?:^|\s)@([^\s]*)$/.exec(before);
  if (mentionMatch !== null) {
    const query = mentionMatch[1] ?? "";
    const start = caret - query.length - 1;
    return { kind: "mention", query, start, end: caret };
  }
  return null;
}

export interface ModelOption {
  id: string;
  profileId: string;
  model: ModelSelection;
  label: string;
  detail: string;
  provider: ReturnType<typeof badgeForProfile>;
}

export function buildModelOptions(providers: readonly ProviderEntry[] | undefined): ModelOption[] {
  if (!providers) return [];
  const options: ModelOption[] = [];
  for (const entry of providers) {
    if (!entry.profile.enabled) continue;
    const provider = badgeForProfile(entry.profile);
    for (const info of entry.status?.models ?? []) {
      const efforts: (Effort | undefined)[] = info.efforts.length > 0 ? info.efforts : [undefined];
      for (const effort of efforts) {
        options.push({
          id: `${entry.profile.id}:${info.id}:${effort ?? ""}`,
          profileId: entry.profile.id,
          model: effort ? { model: info.id, effort } : { model: info.id },
          label: info.label || info.id,
          detail: effort ? `${effort} · ${provider.label}` : provider.label,
          provider,
        });
      }
    }
  }
  return options;
}

function compactCount(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (value >= 1_000) return `${Math.round(value / 1_000)}k`;
  return String(value);
}

export function formatContextUsage(
  tokens: TokenUsage | null,
): { text: string; tone?: "warning" | "danger"; title: string } | null {
  if (tokens === null) return null;
  if (tokens.contextTokens !== undefined && tokens.contextWindow !== undefined) {
    const ratio = tokens.contextTokens / tokens.contextWindow;
    const pct = Math.round(ratio * 100);
    return {
      text: `${compactCount(tokens.contextTokens)} / ${compactCount(tokens.contextWindow)}`,
      tone: ratio >= 0.9 ? "danger" : ratio >= 0.75 ? "warning" : undefined,
      title: `Context window: ${tokens.contextTokens.toLocaleString()} of ${tokens.contextWindow.toLocaleString()} tokens (${pct}%)`,
    };
  }
  const total = tokens.inputTokens + tokens.outputTokens;
  if (total === 0) return null;
  return {
    text: `${compactCount(total)} tok`,
    title: `${tokens.inputTokens.toLocaleString()} input, ${tokens.outputTokens.toLocaleString()} output tokens`,
  };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** The name the provider gives a model ("Opus 5.5"), or the model id when it gives none. */
export function modelDisplayName(entry: ProviderEntry | undefined, modelId: string): string {
  const info = entry?.status?.models.find((model) => model.id === modelId);
  return info?.label || modelId;
}

/** The inline `/usage-limits` line: this thread's provider windows, never a turn. */
export function usageLimitsSummary(entry: ProviderEntry | undefined): string {
  if (entry === undefined) return "No provider is selected for this thread.";
  const windows = entry.quota?.windows ?? [];
  if (windows.length === 0) {
    return `${entry.profile.label} reports no usage windows yet. Refresh its quota in Settings.`;
  }
  const parts = windows.map((window) => {
    const reset =
      window.resetsAt === null ? "" : ` (resets ${new Date(window.resetsAt).toLocaleTimeString()})`;
    return `${window.label} ${Math.round(window.usedPercent)}%${reset}`;
  });
  return `${entry.profile.label}: ${parts.join(" · ")}`;
}

export async function uploadAttachment(file: File, token: string): Promise<Attachment> {
  if (new URLSearchParams(location.search).has("demo")) {
    return {
      id: `demo-att-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      kind: file.type.startsWith("image/") ? "image" : "file",
      name: file.name || "attachment",
      mime: file.type || "application/octet-stream",
      path: `/demo/attachments/${file.name || "attachment"}`,
      bytes: file.size,
    };
  }

  const headers: Record<string, string> = {
    "content-type": file.type || "application/octet-stream",
    "x-filename": encodeURIComponent(file.name || "attachment"),
  };
  if (token !== "") headers.authorization = `Bearer ${token}`;

  const response = await fetch("/api/attachments", {
    method: "POST",
    headers,
    body: file,
  });

  if (!response.ok) {
    let message = `Upload failed (${response.status})`;
    try {
      const data = (await response.json()) as { error?: { message?: unknown } };
      if (typeof data.error?.message === "string" && data.error.message.trim() !== "") {
        message = data.error.message;
      }
    } catch {
      // Keep status fallback.
    }
    throw new Error(message);
  }

  const json: unknown = await response.json();
  const parsed = AttachmentSchema.safeParse(json);
  if (!parsed.success) {
    throw new Error("Server returned an invalid attachment payload.");
  }
  return parsed.data;
}
