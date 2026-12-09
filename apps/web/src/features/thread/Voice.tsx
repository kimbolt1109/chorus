import type { ProviderProfile } from "@chorus/core";

import { DotCharacter } from "@/ui/display/DotCharacter";
import { badgeForProfile } from "@/ui/display/ProviderBadge";

/** The agent's dot character on its identity gradient: 18 in a chip, 24 in a turn, 32 in a list. */
export function Voice({ profile, size }: { profile: ProviderProfile; size: 18 | 24 | 32 }) {
  return <DotCharacter sprite={badgeForProfile(profile).provider} size={size} decorative />;
}
