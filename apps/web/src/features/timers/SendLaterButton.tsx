import type { Timer } from "@chorus/core";
import { useEffect, useId, useRef, useState } from "react";

import { useRpc } from "@/features/sync/useRpc";
import { useToast } from "@/ui/overlays/useToast";

import { TimerIcon } from "./TimerIcon";
import { buildDraft, triggerHint, whenPhrase, type TimerFormValues } from "./timerFormModel";
import { shortMessage, threadTargetHandle } from "./timersModel";
import { useNow } from "./useNow";
import "./TimersShared.css";
import "./SendLater.css";

type When = "in" | "at";

const FIRST_TIME = "09:00";

/**
 * A clock button for the composer: opens a small popover that schedules the composer's text to
 * this thread through `timers.create`, after a delay or at a clock time.
 */
export function SendLaterButton({
  threadId,
  text,
  preview = text,
  remarks = [],
  disabled,
  placement = "above",
  returnFocus,
  onScheduled,
}: {
  threadId: string;
  /** What will be sent. */
  text: string;
  /** The part of it the owner knows as their message. */
  preview?: string;
  /** What else goes along or stays behind, one line each. */
  remarks?: readonly string[];
  disabled?: boolean;
  /** Which side of the button the popover opens on. */
  placement?: "above" | "below";
  /** Takes the focus when the popover closes; without it the button does. */
  returnFocus?(): void;
  /** Called once the timer is set, so the composer can clear its draft. */
  onScheduled?(timer: Timer): void;
}) {
  const { client } = useRpc();
  const toast = useToast();
  const ids = useId();
  const root = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [when, setWhen] = useState<When>("in");
  const [delay, setDelay] = useState("30");
  const [unit, setUnit] = useState<TimerFormValues["unit"]>("minutes");
  const [time, setTime] = useState(FIRST_TIME);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const now = useNow(15_000, open);

  const values: TimerFormValues = {
    message: text,
    trigger: when,
    time,
    delay,
    unit,
    profileId: null,
    targets: [threadTargetHandle(threadId)],
  };
  const draft = buildDraft(values);
  const hint = draft.ok || text.trim() === "" ? triggerHint(values, now) : draft.reason;

  function close() {
    setOpen(false);
    setError(null);
    if (returnFocus === undefined) button.current?.focus();
    else returnFocus();
  }

  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) {
      if (root.current !== null && !root.current.contains(event.target as Node)) {
        setOpen(false);
        setError(null);
      }
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  async function schedule() {
    if (!draft.ok || working) return;
    // The Schedule button is about to be disabled, which would drop the focus on the page. There a
    // bare Y answers an open approval, so a text field holds it until the server has answered.
    field.current?.focus();
    setWorking(true);
    setError(null);
    try {
      const timer = await client.call("timers.create", draft.draft);
      toast({
        kind: "success",
        title: "Message scheduled",
        message: `Sends ${whenPhrase(values, now) ?? "later"} to this thread.`,
      });
      close();
      onScheduled?.(timer);
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "Could not schedule the message.");
    } finally {
      setWorking(false);
    }
  }

  return (
    <span className="sendlater tm-root" ref={root}>
      <button
        type="button"
        ref={button}
        className="tm-icon-btn"
        aria-label="Send later"
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <TimerIcon name="clock" />
      </button>
      {open && (
        <div
          className={
            placement === "below" ? "sendlater__pop sendlater__pop--below" : "sendlater__pop"
          }
          role="dialog"
          aria-label="Send later"
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.stopPropagation();
              close();
            }
          }}
        >
          <div className="sendlater__head">Send later</div>
          {text.trim() === "" ? (
            <p className="tm-field__hint">Write a message first, then pick when it goes.</p>
          ) : (
            preview.trim() !== "" && (
              <p className="tm-sub sendlater__preview">&quot;{shortMessage(preview, 60)}&quot;</p>
            )
          )}
          {remarks.map((remark) => (
            <p className="tm-field__hint" key={remark}>
              {remark}
            </p>
          ))}
          <div className="tm-seg tm-seg--fill" role="group" aria-label="When">
            <button
              type="button"
              className="tm-seg__item"
              aria-pressed={when === "in"}
              onClick={() => setWhen("in")}
            >
              After a delay
            </button>
            <button
              type="button"
              className="tm-seg__item"
              aria-pressed={when === "at"}
              onClick={() => setWhen("at")}
            >
              At a time
            </button>
          </div>
          {when === "in" ? (
            <div className="tm-chips">
              <input
                ref={field}
                className="tm-input tm-input--short"
                value={delay}
                readOnly={working}
                aria-label="Delay"
                inputMode="numeric"
                autoFocus
                onChange={(event) => setDelay(event.target.value)}
              />
              <div className="tm-seg" role="group" aria-label="Unit">
                {(["minutes", "hours"] as const).map((choice) => (
                  <button
                    type="button"
                    className="tm-seg__item"
                    aria-pressed={unit === choice}
                    key={choice}
                    onClick={() => setUnit(choice)}
                  >
                    {choice === "minutes" ? "Minutes" : "Hours"}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <input
              ref={field}
              className="tm-input tm-input--short"
              value={time}
              readOnly={working}
              aria-label="Time, 24-hour"
              inputMode="numeric"
              autoFocus
              onChange={(event) => setTime(event.target.value)}
            />
          )}
          {hint !== null && (
            <p className="tm-field__hint" id={`${ids}-hint`}>
              {hint}
            </p>
          )}
          {error !== null && (
            <p className="sendlater__error" role="alert">
              {error}
            </p>
          )}
          <div className="sendlater__foot">
            <button type="button" className="tm-btn tm-btn--quiet tm-btn--mini" onClick={close}>
              Cancel
            </button>
            <button
              type="button"
              className="tm-btn tm-btn--primary tm-btn--mini"
              disabled={!draft.ok || working}
              aria-describedby={`${ids}-hint`}
              onClick={() => void schedule()}
            >
              Schedule
            </button>
          </div>
        </div>
      )}
    </span>
  );
}
