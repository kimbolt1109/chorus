import type { Council, ProviderEntry } from "@chorus/core";

import { Icon } from "@/ui/icons/Icon";

import { decisionChips, modelLabel, voiceSeat, waitingNote } from "./councilView";
import { Bullets, Chip, Glyph, InlineText, UrielMark, Voice } from "./parts";

/** The chair's decision: recommendation, how sure, what was checked, and the dissent in view. */
export function DecisionCard({
  council,
  providers,
  onStartThread,
  starting,
}: {
  council: Council;
  providers: readonly ProviderEntry[];
  onStartThread(): void;
  starting: boolean;
}) {
  const record = council.decision;
  const chips = decisionChips(council);
  if (record === null || chips === null) return null;
  const { recommendation, reasons, dissent, openQuestions, nextSteps } = record.block;

  return (
    <section className="council-card council-decision" aria-labelledby="council-decision-h">
      <div className="council-decision__main">
        <h2 className="council-eyebrow" id="council-decision-h">
          Chair's decision
        </h2>
        <p className="council-decision__rec">
          <InlineText text={recommendation} />
        </p>
        <div className="council-chips">
          <Chip tone={chips.agreement.tone}>{chips.agreement.text}</Chip>
          <Chip tone={chips.confidence.tone}>{chips.confidence.text}</Chip>
          {chips.verification !== null && (
            <Chip
              tone={chips.verification.tone}
              icon={chips.verification.passed ? <Icon name="check" /> : undefined}
            >
              {chips.verification.text}
            </Chip>
          )}
          {chips.fallbackChair && <Chip tone="warn">A voice chaired, the chair failed</Chip>}
        </div>
        <Bullets items={reasons} label="Reasons" />
        <div className="council-chips">
          <button
            className="council-btn council-btn--primary"
            onClick={onStartThread}
            disabled={starting}
            aria-busy={starting || undefined}
          >
            {starting ? "Starting a thread…" : "Start a thread from this"}
          </button>
        </div>
      </div>
      <div className="council-decision__side">
        {dissent.map((entry, index) => {
          const seat = voiceSeat(council, entry.label);
          return (
            <div className="council-well" role="group" aria-label="Dissent" key={index}>
              <div className="council-answer__head">
                {seat !== undefined && (
                  <Voice profileId={seat.model.profileId} providers={providers} />
                )}
                <span>
                  <span className="council-answer__label">Dissent from {entry.label}</span>
                  {seat !== undefined && `, ${modelLabel(seat.model, providers)}`}
                </span>
              </div>
              <p>"{entry.point}"</p>
            </div>
          );
        })}
        {openQuestions.length > 0 && (
          <div className="council-field">
            <h3 className="council-field__label">Open questions</h3>
            <Bullets items={openQuestions} />
          </div>
        )}
        {nextSteps.length > 0 && (
          <div className="council-field">
            <h3 className="council-field__label">Next steps</h3>
            <Bullets items={nextSteps} />
          </div>
        )}
      </div>
    </section>
  );
}

/** Shown in place of the decision: what the council is doing, or why it stopped. */
export function StatusCard({
  council,
  providers,
}: {
  council: Council;
  providers: readonly ProviderEntry[];
}) {
  if (council.status === "failed" || council.status === "cancelled") {
    const failed = council.status === "failed";
    return (
      <section className="council-card council-wait" aria-live="polite">
        <Glyph tone={failed ? "bad" : "group"} icon={failed ? "circle-x" : "clock"} />
        <div>
          <div className="council-wait__title">
            {failed ? "The council stopped" : "The council was cancelled"}
          </div>
          <div className="council-wait__sub">
            {failed
              ? (council.error ?? "It could not finish.")
              : "What the voices answered is kept below."}
          </div>
        </div>
      </section>
    );
  }
  const note = waitingNote(council, providers);
  if (note === null) return null;
  return (
    <section className="council-card council-wait" aria-live="polite">
      <UrielMark size={28} />
      <div>
        <div className="council-wait__title">{note.title}</div>
        <div className="council-wait__sub">{note.sub}</div>
      </div>
    </section>
  );
}
