import type { Timer } from "@chorus/core";
import type { Ref } from "react";

import { DotCharacter } from "@/ui/display/DotCharacter";

import { orbLabel } from "./orbModel";
import { ringProgress } from "./timersModel";
import "./Orb.css";

const RING_RADIUS = 25.5;
const RING_LENGTH = 160.2;

/** The closed orb: 64 px, the next timer's ring, the mark, and a dot when something needs you. */
export function Orb({
  next,
  now,
  needs,
  working,
  onOpen,
  buttonRef,
}: {
  next: Timer | null;
  now: number;
  needs: number;
  working: number;
  onOpen(): void;
  buttonRef?: Ref<HTMLButtonElement>;
}) {
  const progress = next === null ? 0 : ringProgress(next, now);
  return (
    <button
      type="button"
      ref={buttonRef}
      className="orb"
      aria-label={orbLabel(next, now, needs)}
      onClick={onOpen}
    >
      {next !== null && (
        <svg className="orb__ring" viewBox="0 0 56 56" aria-hidden="true">
          <circle className="tm-ring__track" cx="28" cy="28" r={RING_RADIUS} />
          {progress > 0 && (
            <circle
              className="tm-ring__arc"
              cx="28"
              cy="28"
              r={RING_RADIUS}
              strokeDasharray={RING_LENGTH}
              strokeDashoffset={RING_LENGTH * (1 - progress)}
            />
          )}
        </svg>
      )}
      <DotCharacter sprite="uriel" size={28} state={working > 0 ? "speaking" : "idle"} decorative />
      {needs > 0 && <span className="orb__dot" aria-hidden="true" />}
    </button>
  );
}
