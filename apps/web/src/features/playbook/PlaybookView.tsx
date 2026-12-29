import type { LessonStatus, LessonView } from "@chorus/core";
import { useState, type ReactNode } from "react";

import { useActivityClock } from "@/features/shell/useActivityClock";
import { useShell } from "@/features/sync/useShell";
import { Button } from "@/ui/controls/Button";
import { Icon } from "@/ui/icons/Icon";

import { LessonCard } from "./LessonCard";
import { LessonDialog } from "./LessonDialog";
import { lessonsWith, MODES } from "./playbookModel";
import { ReflectionList } from "./ReflectionList";
import { usePlaybook } from "./usePlaybook";
import "./Playbook.css";

/** `/playbook`: what Uriel learned from its own team runs, what it is still testing, and why. */
export function PlaybookView() {
  const playbook = usePlaybook();
  const { data: shell } = useShell();
  const now = useActivityClock();
  const [dialog, setDialog] = useState<{ view: LessonView | null } | null>(null);
  const { snapshot, error, busy } = playbook;

  const lessonList = (status: LessonStatus): ReactNode => {
    if (snapshot === null) return null;
    return (
      <ul className="playbook-list">
        {lessonsWith(snapshot, status).map((view) => (
          <LessonCard
            key={view.lesson.id}
            snapshot={snapshot}
            view={view}
            busy={busy}
            onDecide={(action) => void playbook.decide(view.lesson.id, action)}
            onEdit={() => setDialog({ view })}
          />
        ))}
      </ul>
    );
  };
  const count = (status: LessonStatus): number =>
    snapshot === null ? 0 : lessonsWith(snapshot, status).length;
  const latestRunId = snapshot?.latestRunId ?? null;
  const learned = snapshot !== null && snapshot.lessons.length > 0;

  return (
    <div className="playbook-scroll">
      <div className="playbook-page">
        <header className="playbook-head">
          <div className="playbook-head__copy">
            <h1 className="playbook-title">Playbook</h1>
            <p className="playbook-lede">
              Lessons Uriel learned from its own team runs. A lesson that was tried stays only if
              tasks that got it pass review the first time more often than tasks that did not.
            </p>
          </div>
          <Button icon="plus" onClick={() => setDialog({ view: null })}>
            Write a lesson
          </Button>
        </header>

        {error !== null && (
          <div className="playbook-callout" role="alert">
            <Icon name="alert-circle" size="sm" />
            <span>{snapshot === null ? error : `${error} Showing the last reading.`}</span>
            <Button variant="ghost" onClick={() => void playbook.refresh()}>
              Try again
            </Button>
          </div>
        )}

        {snapshot === null && error === null && (
          <div
            className="skeleton playbook-loading"
            aria-busy="true"
            aria-label="Loading the playbook"
          />
        )}

        {snapshot !== null && (
          <>
            {count("proposed") > 0 && (
              <Section title="Waiting for you">{lessonList("proposed")}</Section>
            )}
            {count("trial") > 0 && (
              <Section
                title="On trial"
                note="Half of the matching tasks get the lesson, the other half do not."
              >
                {lessonList("trial")}
              </Section>
            )}
            {count("in_use") > 0 && <Section title="In use">{lessonList("in_use")}</Section>}

            {!learned && (
              <section className="playbook-card playbook-empty">
                <h2 className="playbook-card__title">No lessons yet</h2>
                <p className="playbook-note">
                  {latestRunId === null
                    ? "When a team run finishes and a task had to be sent back, Uriel looks for the cause and suggests a lesson here."
                    : "Uriel looks for a lesson when a task had to be sent back. You can also ask it to look at your last team run now."}
                </p>
                {latestRunId !== null && snapshot.mode !== "off" && (
                  <Button
                    variant="primary"
                    disabled={busy}
                    onClick={() => void playbook.learn(latestRunId)}
                  >
                    Learn from the last run
                  </Button>
                )}
              </section>
            )}

            <section className="playbook-card" aria-labelledby="playbook-mode-h">
              <h2 className="playbook-card__title" id="playbook-mode-h">
                How Uriel learns
              </h2>
              <div className="seg playbook-modes" role="group" aria-labelledby="playbook-mode-h">
                {MODES.map((mode) => (
                  <button
                    type="button"
                    key={mode.value}
                    aria-pressed={snapshot.mode === mode.value}
                    disabled={busy}
                    onClick={() => void playbook.setMode(mode.value)}
                  >
                    {mode.label}
                  </button>
                ))}
              </div>
              <p className="playbook-note">
                {MODES.find((mode) => mode.value === snapshot.mode)?.about}
              </p>
              <p className="playbook-note">
                Reviewers, checks and pass scores can never be changed by a lesson.
              </p>
            </section>

            {snapshot.reflections.length > 0 && (
              <Section
                title="Learned from"
                action={
                  learned && latestRunId !== null && snapshot.mode !== "off" ? (
                    <Button
                      variant="ghost"
                      disabled={busy}
                      onClick={() => void playbook.learn(latestRunId)}
                    >
                      Learn from the last run
                    </Button>
                  ) : undefined
                }
              >
                <ReflectionList
                  reflections={snapshot.reflections}
                  now={now}
                  busy={busy}
                  onLearn={(runId) => void playbook.learn(runId)}
                />
              </Section>
            )}

            {count("retired") > 0 && (
              <details className="playbook-card playbook-retired">
                <summary className="playbook-card__title">Retired ({count("retired")})</summary>
                <p className="playbook-note">
                  No agent gets these. Uriel keeps them so it does not suggest them again.
                </p>
                {lessonList("retired")}
              </details>
            )}
          </>
        )}
      </div>

      {dialog !== null && (
        <LessonDialog
          view={dialog.view}
          projects={shell?.projects ?? []}
          busy={busy}
          onDismiss={() => setDialog(null)}
          onSave={(params) => {
            void playbook.save(params).then((saved) => {
              if (saved) setDialog(null);
            });
          }}
        />
      )}
    </div>
  );
}

function Section({
  title,
  note,
  action,
  children,
}: {
  title: string;
  note?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="playbook-card" aria-label={title}>
      <div className="playbook-card__head">
        <h2 className="playbook-card__title">{title}</h2>
        {action}
      </div>
      {note !== undefined && <p className="playbook-note">{note}</p>}
      {children}
    </section>
  );
}
