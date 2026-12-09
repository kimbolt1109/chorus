import type { Timer } from "@chorus/core";

import { TimerIcon } from "./TimerIcon";
import { TimerRing } from "./TimerRing";
import { formatDayTime } from "./timeWords";
import { settledAt, shortMessage, STATE_LABELS, timerWhen, type DeliveryRow } from "./timersModel";

const CHIP_TONES: Record<Timer["state"], string> = {
  scheduled: "tm-chip tm-chip--blue",
  sent: "tm-chip tm-chip--ok",
  partial: "tm-chip tm-chip--warn",
  cancelled: "tm-chip",
  failed: "tm-chip tm-chip--bad",
};

export function UpcomingRow({
  timer,
  now,
  description,
  busy,
  onSendNow,
  onCancel,
}: {
  timer: Timer;
  now: number;
  description: string;
  busy: boolean;
  onSendNow(): void;
  onCancel(): void;
}) {
  const label = shortMessage(timer.message);
  return (
    <article className="tm-titem">
      <TimerRing timer={timer} now={now} />
      <div className="tm-titem__body">
        <div className="tm-titem__top">
          <span className="tm-when">{timerWhen(timer, now)}</span>
          <span className={CHIP_TONES[timer.state]}>{STATE_LABELS[timer.state]}</span>
          <span className="tm-spacer" />
          <button
            type="button"
            className="tm-btn tm-btn--secondary tm-btn--chip"
            aria-label={`Send now: "${label}"`}
            disabled={busy}
            onClick={onSendNow}
          >
            Send now
          </button>
          <button
            type="button"
            className="tm-btn tm-btn--quiet tm-btn--chip"
            aria-label={`Cancel: "${label}"`}
            disabled={busy}
            onClick={onCancel}
          >
            Cancel
          </button>
        </div>
        <div className="tm-titem__msg">&quot;{timer.message}&quot;</div>
        <div className="tm-sub tm-sub--wrap">{description}</div>
      </div>
    </article>
  );
}

export function NeedsLookRow({
  timer,
  now,
  rows,
  busy,
  onRetry,
  onFocusTarget,
}: {
  timer: Timer;
  now: number;
  rows: readonly DeliveryRow[];
  busy: boolean;
  onRetry(): void;
  onFocusTarget(handle: string): void;
}) {
  return (
    <article className="tm-titem">
      <TimerRing timer={timer} now={now} />
      <div className="tm-titem__body">
        <div className="tm-titem__top">
          <span className="tm-when">{timerWhen(timer, now)}</span>
          <span className={CHIP_TONES[timer.state]}>{STATE_LABELS[timer.state]}</span>
          <span className="tm-spacer" />
          <button
            type="button"
            className="tm-btn tm-btn--secondary tm-btn--chip"
            aria-label={`Retry: "${shortMessage(timer.message)}"`}
            disabled={busy}
            onClick={onRetry}
          >
            Retry
          </button>
        </div>
        <div className="tm-titem__msg">&quot;{timer.message}&quot;</div>
      </div>
      <ul className="tm-steps" aria-label="Results per target">
        {rows.map((row) => (
          <li key={row.handle}>
            {row.canFocus ? (
              <button
                type="button"
                className="tm-step"
                title="Bring it to the front"
                onClick={() => onFocusTarget(row.handle)}
              >
                <StepBody row={row} />
              </button>
            ) : (
              <div className="tm-step">
                <StepBody row={row} />
              </div>
            )}
          </li>
        ))}
      </ul>
    </article>
  );
}

function StepBody({ row }: { row: DeliveryRow }) {
  return (
    <>
      <span>{row.label}</span>
      <span className="tm-step__note">{row.note}</span>
      <span className={row.status === "sent" ? "tm-chip tm-chip--ok" : "tm-chip tm-chip--bad"}>
        {row.status === "sent" ? "Sent" : "Failed"}
      </span>
    </>
  );
}

export function HistoryRow({
  timer,
  now,
  outcome,
}: {
  timer: Timer;
  now: number;
  outcome: string;
}) {
  const cancelled = timer.state === "cancelled";
  return (
    <div className="tm-item">
      <span className={cancelled ? "tm-voice tm-voice--group" : "tm-voice tm-voice--ok"}>
        <TimerIcon name={cancelled ? "close" : "check"} />
      </span>
      <div className="tm-item__main">
        <div className="tm-item__title">&quot;{timer.message}&quot;</div>
        <div className="tm-sub">{outcome}</div>
      </div>
      <span className="tm-item__time">{formatDayTime(settledAt(timer), now)}</span>
    </div>
  );
}
