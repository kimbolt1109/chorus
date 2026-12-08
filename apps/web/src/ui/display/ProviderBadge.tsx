import type { ProviderKind, ProviderProfile } from "@chorus/core";

import "./ProviderBadge.css";

export type BadgeProvider = ProviderKind | "agy";

export function badgeForProfile(profile: ProviderProfile): {
  provider: BadgeProvider;
  label: string;
} {
  return {
    provider: profile.kind === "acp" && profile.flavor === "agy" ? "agy" : profile.kind,
    label: profile.label,
  };
}

const identity = {
  claude: { mark: "Cl", label: "Claude" },
  codex: { mark: "Cx", label: "Codex" },
  agy: { mark: "Ag", label: "Antigravity" },
  qwen: { mark: "Qw", label: "Qwen" },
  hermes: { mark: "Hm", label: "Hermes" },
  tui: { mark: "Tu", label: "TUI" },
  replay: { mark: "Re", label: "Replay" },
  acp: { mark: "Ac", label: "ACP" },
} satisfies Record<BadgeProvider, { mark: string; label: string }>;

export function ProviderBadge({
  provider,
  label,
  model,
  quiet,
  markOnly,
  large,
}: {
  provider: BadgeProvider;
  label?: string;
  model?: string;
  quiet?: boolean;
  markOnly?: boolean;
  large?: boolean;
}) {
  const description = label ?? identity[provider].label;
  return (
    <span
      className={[
        "prov",
        (quiet || markOnly) && "prov--quiet",
        markOnly && "prov--mark-only",
        large && "prov--lg",
      ]
        .filter(Boolean)
        .join(" ")}
      data-p={provider}
      role={markOnly ? "img" : undefined}
      aria-label={markOnly ? description : undefined}
    >
      <span className="prov__mark" aria-hidden="true">
        {identity[provider].mark}
      </span>
      {!markOnly && description}
      {!markOnly && model && <span className="prov__model">{model}</span>}
    </span>
  );
}
