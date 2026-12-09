import {
  dotSpriteForProfile,
  resolveDotSpriteId,
  type DotSpriteId,
  type DotSpriteState,
  type ProviderEntry,
} from "@chorus/core";
import type { ReactNode } from "react";

import { DotCharacter } from "@/ui/display/DotCharacter";
import { Icon, type IconName } from "@/ui/icons/Icon";

import type { Tone } from "./councilView";

export function spriteForProfile(
  profileId: string,
  providers: readonly ProviderEntry[],
): DotSpriteId {
  const entry = providers.find((candidate) => candidate.profile.id === profileId);
  return entry === undefined
    ? resolveDotSpriteId(profileId, null, profileId)
    : dotSpriteForProfile(entry.profile).sprite;
}

/** A voice: the tool's dot character on its identity disc. The name always sits next to it. */
export function Voice({
  profileId,
  providers,
  size = 24,
  state,
}: {
  profileId: string;
  providers: readonly ProviderEntry[];
  size?: 18 | 24 | 32;
  state?: DotSpriteState;
}) {
  return (
    <DotCharacter
      sprite={spriteForProfile(profileId, providers)}
      state={state}
      size={size}
      decorative
    />
  );
}

/** The Uriel mark, speaking while the council works. */
export function UrielMark({ size = 16 }: { size?: 16 | 28 }) {
  return <DotCharacter sprite="uriel" state="speaking" size={size} decorative />;
}

export function Chip({
  tone = "plain",
  mono,
  icon,
  children,
}: {
  tone?: Tone;
  mono?: boolean;
  icon?: ReactNode;
  children: ReactNode;
}) {
  return (
    <span
      className={[
        "council-chip",
        tone !== "plain" && `council-chip--${tone}`,
        mono && "council-chip--mono",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {icon}
      {children}
    </span>
  );
}

/** A status glyph: a 24 circle in a state tint holding a 14 icon. */
export function Glyph({ tone, icon }: { tone: "ok" | "bad" | "warn" | "group"; icon: IconName }) {
  return (
    <span className={`council-glyph council-glyph--${tone}`} aria-hidden="true">
      <Icon name={icon} size="sm" />
    </span>
  );
}

/** Text in which `backticks` mark code. */
export function InlineText({ text }: { text: string }) {
  return (
    <>
      {text
        .split(/(`[^`]+`)/)
        .map((part, index) =>
          part.length > 2 && part.startsWith("`") && part.endsWith("`") ? (
            <code key={index}>{part.slice(1, -1)}</code>
          ) : (
            part
          ),
        )}
    </>
  );
}

export function Bullets({ items, label }: { items: readonly string[]; label?: string }) {
  if (items.length === 0) return null;
  return (
    <ul className="council-bullets" aria-label={label}>
      {items.map((item, index) => (
        <li key={index}>
          <InlineText text={item} />
        </li>
      ))}
    </ul>
  );
}
