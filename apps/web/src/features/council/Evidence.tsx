import type { Council, ProviderEntry } from "@chorus/core";

import {
  asDecided,
  confidenceLabel,
  critiqueView,
  latestAnswers,
  latestCritiques,
  latestVerification,
  leadingLabel,
  modelLabel,
  rankSummary,
  verificationTitle,
  voiceSeat,
} from "./councilView";
import { Bullets, Chip, Glyph, InlineText, Voice } from "./parts";
import { Icon } from "@/ui/icons/Icon";

/** The anonymous answers, side by side. */
export function Answers({
  council,
  providers,
}: {
  council: Council;
  providers: readonly ProviderEntry[];
}) {
  const read = asDecided(council);
  const answers = latestAnswers(read);
  if (answers.length === 0) return null;
  const critiques = latestCritiques(read);
  const verification = latestVerification(read);
  return (
    <section className="council-section" aria-labelledby="council-answers-h">
      <h2 className="council-section__head" id="council-answers-h">
        Answers
        <span className="council-section__count">
          The voices did not see who wrote what. You do.
        </span>
      </h2>
      <div className="council-cols">
        {answers.map((answer) => {
          const seat = voiceSeat(council, answer.label);
          const rank = rankSummary(answer.label, critiques);
          const revised = critiques.some(
            (critique) => critique.seatId === answer.seatId && critique.block.changedPosition,
          );
          const won =
            verification !== null &&
            verification.block.passed &&
            verification.block.winningLabel === answer.label;
          return (
            <article className="council-card council-answer" key={answer.seatId}>
              <div className="council-answer__head">
                {seat !== undefined && (
                  <Voice profileId={seat.model.profileId} providers={providers} />
                )}
                <span>
                  <span className="council-answer__label">{answer.label}</span>
                  {seat !== undefined && ` ${modelLabel(seat.model, providers)}`}
                </span>
              </div>
              <p>
                <InlineText text={answer.block.position} />
              </p>
              <Bullets items={answer.block.keyPoints} />
              <div className="council-answer__foot">
                <Chip>{confidenceLabel(answer.block.confidence)}</Chip>
                {seat?.lens && <Chip>{seat.lens}</Chip>}
                {rank !== null && <Chip tone="blue">{rank}</Chip>}
                {revised && <Chip tone="warn">Revised after cross-check</Chip>}
                {won && (
                  <Chip tone="ok" icon={<Icon name="check" />}>
                    Won verification
                  </Chip>
                )}
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}

/** What each voice thought of the others, without names. */
export function CrossCheck({
  council,
  providers,
}: {
  council: Council;
  providers: readonly ProviderEntry[];
}) {
  const critiques = latestCritiques(asDecided(council));
  if (critiques.length === 0) return null;
  return (
    <section className="council-section" aria-labelledby="council-cross-h">
      <h2 className="council-section__head" id="council-cross-h">
        Cross-check
        <span className="council-section__count">
          Each voice ranked the others without seeing names
        </span>
      </h2>
      <div className="council-card">
        {critiques.map((critique) => {
          const view = critiqueView(critique);
          const seat = voiceSeat(council, view.label);
          return (
            <div className="council-item" key={view.seatId}>
              {seat !== undefined ? (
                <Voice profileId={seat.model.profileId} providers={providers} />
              ) : (
                <span />
              )}
              <div>
                <div className="council-item__title">{view.title}</div>
                {view.detail !== "" && (
                  <div className="council-item__sub council-item__sub--wrap">{view.detail}</div>
                )}
              </div>
              <Chip tone={view.chip.tone}>{view.chip.text}</Chip>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** The verifier's check of the leading answer against the plan's checks. */
export function Verification({
  council,
  providers,
}: {
  council: Council;
  providers: readonly ProviderEntry[];
}) {
  const verifier = council.seats.find((seat) => seat.role === "verifier");
  const read = asDecided(council);
  const record = latestVerification(read);
  const checking = council.status === "verifying" && record?.round !== council.round;
  if (verifier === undefined || (record === null && !checking)) return null;
  const shown = checking ? null : record;
  const leading = leadingLabel(council, shown?.round ?? council.round);
  const planned = council.plan?.acceptanceChecks ?? [];
  const checkCount = shown?.block.checks.length ?? planned.length;
  const subject = shown?.block.winningLabel ?? leading ?? null;

  return (
    <section className="council-section" aria-labelledby="council-verify-h">
      <h2 className="council-section__head" id="council-verify-h">
        Verification
        <span className="council-section__count">
          {subject === null ? "The answers" : `Answer ${subject}`} against the plan's checks
        </span>
      </h2>
      <div className="council-card">
        <div className="council-item">
          <Voice profileId={verifier.model.profileId} providers={providers} />
          <div>
            <div className="council-item__title">
              {shown === null
                ? subject === null
                  ? "Checking the answers"
                  : `Checking answer ${subject}`
                : verificationTitle(shown)}
            </div>
            <div className="council-item__sub">
              {modelLabel(verifier.model, providers)}, the verifier
              {checkCount > 0 ? `, read it against ${checkCount} checks` : ""}
            </div>
          </div>
          {shown === null ? (
            <Chip tone="blue">Checking</Chip>
          ) : (
            <Chip tone={shown.block.passed ? "ok" : "warn"}>
              {shown.block.passed ? "Passed" : "Needs fixes"}
            </Chip>
          )}
        </div>
        {shown === null
          ? planned.map((check, index) => (
              <div className="council-item" key={index}>
                <Glyph tone="group" icon="clock" />
                <div>
                  <div className="council-item__title">{check}</div>
                  <div className="council-item__sub council-item__sub--wrap">Checking now</div>
                </div>
                <span />
              </div>
            ))
          : shown.block.checks.map((check, index) => (
              <div className="council-item" key={index}>
                <Glyph tone={check.met ? "ok" : "bad"} icon={check.met ? "check" : "x"} />
                <div>
                  <div className="council-item__title">{check.check}</div>
                  <div className="council-item__sub council-item__sub--wrap">{check.evidence}</div>
                </div>
                <span />
              </div>
            ))}
        {shown?.block.requiredFixes.map((fix, index) => (
          <div className="council-item" key={`fix-${index}`}>
            <Glyph tone="warn" icon="alert-triangle" />
            <div>
              <div className="council-item__title">Fix asked for</div>
              <div className="council-item__sub council-item__sub--wrap">{fix}</div>
            </div>
            <span />
          </div>
        ))}
      </div>
    </section>
  );
}
