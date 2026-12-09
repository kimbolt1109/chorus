import type { ProviderProfile } from "@chorus/core";

import { badgeForProfile } from "@/ui/display/ProviderBadge";
import { DotCharacter } from "@/ui/display/DotCharacter";

import { RailIcon, type RailIconName } from "./RailIcon";
import "./Voice.css";

/** LEDGER voice marks: 18 inside a chip, 24 in rows, 32 in lists. */
export type VoiceSize = 18 | 24 | 32;

/** A provider's dot character on its identity gradient disc. */
export function Voice({
  profile,
  size = 24,
}: {
  profile: ProviderProfile | undefined;
  size?: VoiceSize;
}) {
  if (profile === undefined) return <GroupVoice icon="thread" size={size} />;
  const { provider, label } = badgeForProfile(profile);
  return (
    <span className="voice" data-size={size}>
      <DotCharacter sprite={provider} size={size} label={label} />
    </span>
  );
}

/** A team, a council or Today: a `--paper-2` circle with a 14 px icon, never a gradient. */
export function GroupVoice({
  icon,
  size = 24,
}: {
  icon: RailIconName | "thread";
  size?: VoiceSize;
}) {
  return (
    <span className="voice voice--group" data-size={size} aria-hidden="true">
      <RailIcon name={icon === "thread" ? "council" : icon} small />
    </span>
  );
}
