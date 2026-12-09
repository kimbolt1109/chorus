import {
  DOT_SPRITES,
  dotSpriteForProfile,
  resolveDotSpriteId,
  type DotSpriteId,
  type DotSpriteState,
  type ProviderProfile,
} from "@chorus/core";

import { DotCharacter } from "./DotCharacter";
import "./ProviderBadge.css";

export type BadgeProvider = DotSpriteId;

export function badgeForProfile(profile: ProviderProfile): {
  provider: BadgeProvider;
  label: string;
} {
  return {
    provider: dotSpriteForProfile(profile).sprite,
    label: profile.label,
  };
}

export function ProviderBadge({
  provider,
  label,
  model,
  quiet,
  markOnly,
  large,
  state,
}: {
  provider: BadgeProvider;
  label?: string;
  model?: string;
  quiet?: boolean;
  markOnly?: boolean;
  large?: boolean;
  state?: DotSpriteState;
}) {
  const sprite = resolveDotSpriteId(provider);
  const description = label ?? DOT_SPRITES[sprite].label;
  const dotSize = large ? "lg" : quiet || markOnly ? "sm" : "md";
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
      data-p={sprite}
      role={markOnly ? "img" : undefined}
      aria-label={markOnly ? description : undefined}
    >
      <span className="prov__mark" aria-hidden="true">
        <DotCharacter sprite={sprite} state={state} size={dotSize} decorative />
      </span>
      {!markOnly && description}
      {!markOnly && model && <span className="prov__model">{model}</span>}
    </span>
  );
}
