import type { DotSpriteId } from "@chorus/core";

import { DotCharacter } from "@/ui/display/DotCharacter";

/** The round voice mark a tool, model or custom backend is drawn with. */
export function VoiceMark({ sprite, size = 24 }: { sprite: DotSpriteId; size?: 24 | 32 }) {
  return (
    <span className="set-voice" data-size={size}>
      <DotCharacter sprite={sprite} size={size} decorative />
    </span>
  );
}
