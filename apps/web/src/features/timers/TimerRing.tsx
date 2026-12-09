import type { Timer } from "@chorus/core";

import { TimerIcon, type TimerIconName } from "./TimerIcon";
import { ringProgress, ringTone, type RingTone } from "./timersModel";

const RING_RADIUS = 19.5;
const RING_LENGTH = 122.5;

const ICONS: Partial<Record<RingTone, TimerIconName>> = {
  ok: "check",
  warn: "alert",
  bad: "close",
};

/** The 44 px countdown ring. Scheduled: an arc for the share of the wait that has passed. */
export function TimerRing({ timer, now }: { timer: Timer; now: number }) {
  const tone = ringTone(timer);
  const progress = tone === "scheduled" ? ringProgress(timer, now) : tone === "off" ? 0 : 1;
  const icon = ICONS[tone];
  return (
    <div
      className={
        tone === "scheduled" || tone === "off" ? "tm-ringbox" : `tm-ringbox tm-ringbox--${tone}`
      }
    >
      <svg className="tm-ring" viewBox="0 0 44 44" aria-hidden="true">
        <circle className="tm-ring__track" cx="22" cy="22" r={RING_RADIUS} />
        {progress > 0 && (
          <circle
            className={tone === "scheduled" ? "tm-ring__arc" : `tm-ring__arc tm-ring__arc--${tone}`}
            cx="22"
            cy="22"
            r={RING_RADIUS}
            strokeDasharray={RING_LENGTH}
            strokeDashoffset={RING_LENGTH * (1 - progress)}
          />
        )}
      </svg>
      {icon !== undefined && <TimerIcon name={icon} />}
    </div>
  );
}
