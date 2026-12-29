import type { TeamTask } from "@chorus/core";

import { openQuestions } from "./board";

const SHOWN_PER_TASK = 5;

/** In the task dialog: what this task's agent wants somebody to decide. */
export function TaskQuestions({ task }: { task: TeamTask }) {
  const questions = openQuestions(task);
  if (questions.length === 0) return null;
  return (
    <div className="stack">
      <h4>Open questions</h4>
      <QuestionList questions={questions} label="Open questions" />
    </div>
  );
}

/**
 * At final approval: the questions about work that is in the branch, so the owner sees them first.
 * Merged tasks keep their questions after feedback, so some may be answered by then.
 */
export function RunQuestions({
  tasks,
  feedbackSent,
}: {
  tasks: readonly TeamTask[];
  feedbackSent: boolean;
}) {
  const asked = tasks
    .filter((task) => task.status !== "skipped" && task.status !== "cancelled")
    .map((task) => ({ task, questions: openQuestions(task) }))
    .filter(({ questions }) => questions.length > 0);
  if (asked.length === 0) return null;
  return (
    <section className="final-block" aria-labelledby="open-questions-heading">
      <div className="section-head">
        <h3 id="open-questions-heading">Questions the agents left open</h3>
      </div>
      <p className="faint">
        {feedbackSent && "Your feedback may have settled some of these. "}
        If an answer changes the work, use Send feedback before you finish the run.
      </p>
      {asked.map(({ task, questions }) => {
        const title = task.planned.title;
        const rest = questions.slice(SHOWN_PER_TASK);
        return (
          <div className="stack" key={task.id}>
            <h4>{title}</h4>
            <QuestionList
              questions={questions.slice(0, SHOWN_PER_TASK)}
              label={`Questions from ${title}`}
            />
            {rest.length > 0 && (
              <details>
                <summary>{rest.length} more</summary>
                <QuestionList questions={rest} label={`More questions from ${title}`} />
              </details>
            )}
          </div>
        );
      })}
    </section>
  );
}

function QuestionList({ questions, label }: { questions: readonly string[]; label: string }) {
  return (
    <ul className="task__acceptance" aria-label={label}>
      {questions.map((question, index) => (
        <li key={index}>{question}</li>
      ))}
    </ul>
  );
}
