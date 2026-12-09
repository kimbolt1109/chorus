import type { DotSpriteId, ShellSnapshot, TimerTarget } from "@chorus/core";
import { useEffect, useId, useMemo, useRef, useState } from "react";

import { badgeForProfile } from "@/ui/display/ProviderBadge";
import { DotCharacter } from "@/ui/display/DotCharacter";
import { useToast } from "@/ui/overlays/useToast";

import { TargetPicker } from "./TargetPicker";
import { TimerIcon } from "./TimerIcon";
import {
  buildDraft,
  defaultFormValues,
  scheduleSummary,
  triggerHint,
  type DelayUnit,
  type TimerFormValues,
  type TriggerChoice,
} from "./timerFormModel";
import {
  describeRecipients,
  limitChoices,
  limitSub,
  limitTitle,
  threadIdOfHandle,
} from "./timersModel";
import { useNow } from "./useNow";
import type { TimersApi } from "./useTimers";

const TRIGGERS: readonly { id: TriggerChoice; label: string }[] = [
  { id: "at", label: "At a time" },
  { id: "in", label: "After a delay" },
  { id: "reset", label: "Limit resets" },
];

/** The sprite a thread target wears: its provider's. */
export function spriteForTarget(
  target: TimerTarget,
  shell: ShellSnapshot | null,
): DotSpriteId | null {
  const threadId = threadIdOfHandle(target.handle);
  if (threadId === null || shell === null) return null;
  const thread = shell.threads.find(({ id }) => id === threadId);
  const entry = shell.providers.find(({ profile }) => profile.id === thread?.profileId);
  return entry === undefined ? null : badgeForProfile(entry.profile).provider;
}

/** The "New timer" card: message, when, where, and the two ways to send. */
export function NewTimerForm({ api, shell }: { api: TimersApi; shell: ShellSnapshot | null }) {
  const toast = useToast();
  const now = useNow(15_000);
  const ids = useId();
  const messageId = `${ids}-message`;
  const triggerLabelId = `${ids}-trigger`;
  const targetsLabelId = `${ids}-targets`;
  const summaryId = `${ids}-summary`;
  const [values, setValues] = useState<TimerFormValues>(() => defaultFormValues(Date.now()));
  const preselected = useRef(false);
  const providers = useMemo(() => shell?.providers ?? [], [shell]);
  const choices = useMemo(() => limitChoices(providers, now), [providers, now]);
  const targets = useMemo(() => api.targets ?? [], [api.targets]);

  useEffect(() => {
    if (preselected.current || api.targets === null) return;
    preselected.current = true;
    const current = api.targets.filter((target) => target.isCurrent).map((target) => target.handle);
    if (current.length > 0) {
      setValues((previous) =>
        previous.targets.length > 0 ? previous : { ...previous, targets: current },
      );
    }
  }, [api.targets]);

  // A target that has gone away since it was ticked is neither shown nor sent to.
  const known = useMemo(() => new Set(targets.map((target) => target.handle)), [targets]);
  const effective = useMemo<TimerFormValues>(
    () => ({
      ...values,
      targets: values.targets.filter((handle) => known.has(handle)),
    }),
    [values, known],
  );
  const selected = useMemo(() => new Set(effective.targets), [effective.targets]);
  const draft = buildDraft(effective);
  const canSendNow = effective.message.trim() !== "" && effective.targets.length > 0;
  const hint = triggerHint(effective, now);
  const summary = draft.ok ? scheduleSummary(effective, targets, providers, now) : draft.reason;
  const working = api.busy === "create" || api.busy === "sendNow";

  function patch(next: Partial<TimerFormValues>) {
    setValues((previous) => ({ ...previous, ...next }));
  }

  function chooseTrigger(trigger: TriggerChoice) {
    patch({
      trigger,
      ...(trigger === "reset" && values.profileId === null
        ? { profileId: choices[0]?.profileId ?? null }
        : {}),
    });
  }

  function toggle(handle: string) {
    patch({
      targets: selected.has(handle)
        ? effective.targets.filter((entry) => entry !== handle)
        : [...effective.targets, handle],
    });
  }

  async function setTimer() {
    if (!draft.ok) return;
    const created = await api.create(draft.draft);
    if (created === null) return;
    toast({ kind: "success", title: "Timer set", message: summary });
    patch({ message: "" });
  }

  async function sendNow() {
    if (!canSendNow) return;
    const sent = await api.sendNow(effective.message.trim(), effective.targets);
    if (sent === null) return;
    const recipients = describeRecipients(effective.targets, targets).short;
    if (sent.state === "sent") {
      toast({ kind: "success", title: "Sent", message: `Sent to ${recipients}.` });
      patch({ message: "" });
    } else if (sent.state === "partial") {
      toast({
        kind: "warning",
        title: "Partly sent",
        message: "Some targets did not get it. See Needs a look.",
      });
    } else {
      toast({ kind: "danger", title: "Could not send", message: "See Needs a look." });
    }
  }

  return (
    <section className="tm-card tm-form" aria-labelledby={`${ids}-heading`}>
      <h2 className="tm-form__head" id={`${ids}-heading`}>
        New timer
      </h2>

      <div className="tm-field">
        <label className="tm-field__label" htmlFor={messageId}>
          Message
        </label>
        <textarea
          className="tm-input tm-input--area"
          id={messageId}
          value={values.message}
          onChange={(event) => patch({ message: event.target.value })}
        />
      </div>

      <div className="tm-field">
        <span className="tm-field__label" id={triggerLabelId}>
          Send
        </span>
        <div className="tm-seg tm-seg--fill" role="group" aria-labelledby={triggerLabelId}>
          {TRIGGERS.map((trigger) => (
            <button
              type="button"
              className="tm-seg__item"
              aria-pressed={values.trigger === trigger.id}
              key={trigger.id}
              onClick={() => chooseTrigger(trigger.id)}
            >
              {trigger.label}
            </button>
          ))}
        </div>
        {values.trigger === "at" && (
          <div className="tm-field">
            <input
              className="tm-input tm-input--short"
              value={values.time}
              aria-label="Time, 24-hour"
              inputMode="numeric"
              onChange={(event) => patch({ time: event.target.value })}
            />
            {hint !== null && <p className="tm-field__hint">{hint}</p>}
          </div>
        )}
        {values.trigger === "in" && (
          <div className="tm-field">
            <div className="tm-chips">
              <input
                className="tm-input tm-input--short"
                value={values.delay}
                aria-label="Delay"
                inputMode="numeric"
                onChange={(event) => patch({ delay: event.target.value })}
              />
              <div className="tm-seg" role="group" aria-label="Unit">
                {(["minutes", "hours"] as const).map((unit: DelayUnit) => (
                  <button
                    type="button"
                    className="tm-seg__item"
                    aria-pressed={values.unit === unit}
                    key={unit}
                    onClick={() => patch({ unit })}
                  >
                    {unit === "minutes" ? "Minutes" : "Hours"}
                  </button>
                ))}
              </div>
            </div>
            {hint !== null && <p className="tm-field__hint">{hint}</p>}
          </div>
        )}
        {values.trigger === "reset" &&
          (choices.length === 0 ? (
            <p className="tm-field__hint">No provider is connected yet.</p>
          ) : (
            <div className="tm-picklist" role="radiogroup" aria-label="Limit">
              {choices.map((choice) => {
                const entry = providers.find(({ profile }) => profile.id === choice.profileId);
                return (
                  <button
                    type="button"
                    role="radio"
                    aria-checked={values.profileId === choice.profileId}
                    className="tm-pick"
                    key={choice.profileId}
                    onClick={() => patch({ profileId: choice.profileId })}
                  >
                    <span className="tm-check tm-check--radio">
                      <TimerIcon name="check" />
                    </span>
                    {entry !== undefined && (
                      <DotCharacter
                        sprite={badgeForProfile(entry.profile).provider}
                        size={24}
                        decorative
                      />
                    )}
                    <span className="tm-pick__body">
                      <span className="tm-pick__title">{limitTitle(choice)}</span>
                      <span className="tm-pick__sub">{limitSub(choice, now)}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          ))}
      </div>

      <div className="tm-field">
        <div className="tm-chips">
          <span className="tm-field__label" id={targetsLabelId}>
            Send to
          </span>
          <span className="tm-spacer" />
          {effective.targets.length > 0 && (
            <span className="tm-item__time">{effective.targets.length} selected</span>
          )}
        </div>
        {api.targets === null ? (
          <p className="tm-field__hint">Looking for places to send it…</p>
        ) : targets.length === 0 ? (
          <p className="tm-field__hint">Nothing to send to yet. Open a thread or a terminal.</p>
        ) : (
          <TargetPicker
            labelId={targetsLabelId}
            targets={targets}
            selected={selected}
            spriteFor={(target) => spriteForTarget(target, shell)}
            onToggle={toggle}
          />
        )}
      </div>

      <div className="tm-field">
        <p className="tm-field__hint" id={summaryId}>
          {summary}
        </p>
        <div className="tm-form__foot">
          <span className="tm-spacer" />
          <button
            type="button"
            className="tm-btn tm-btn--secondary"
            aria-describedby={summaryId}
            disabled={!canSendNow || working}
            onClick={() => void sendNow()}
          >
            Send now
          </button>
          <button
            type="button"
            className="tm-btn tm-btn--primary"
            aria-describedby={summaryId}
            disabled={!draft.ok || working}
            onClick={() => void setTimer()}
          >
            Set timer
          </button>
        </div>
      </div>
    </section>
  );
}
