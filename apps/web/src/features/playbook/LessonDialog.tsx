import {
  LESSON_RULE_MAX,
  LESSON_WHY_MAX,
  type LessonRole,
  type LessonView,
  type Project,
  type RpcParams,
} from "@chorus/core";
import { useState, type FormEvent } from "react";

import { Button } from "@/ui/controls/Button";
import { Input } from "@/ui/controls/Input";
import { Select } from "@/ui/controls/Select";
import { Dialog } from "@/ui/overlays/Dialog";

const EVERY_PROJECT = "";

/** Writes a new lesson, or rewords one. */
export function LessonDialog({
  view,
  projects,
  busy,
  onSave,
  onDismiss,
}: {
  view: LessonView | null;
  projects: readonly Project[];
  busy: boolean;
  onSave(params: RpcParams<"playbook.save">): void;
  onDismiss(): void;
}) {
  const [rule, setRule] = useState(view?.lesson.rule ?? "");
  const [why, setWhy] = useState(view?.lesson.why ?? "");
  const [role, setRole] = useState<LessonRole>(view?.lesson.role ?? "builder");
  const [projectId, setProjectId] = useState(view?.lesson.projectId ?? EVERY_PROJECT);
  const measured = view !== null && view.lesson.results.length > 0;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (rule.trim() === "") return;
    onSave({
      ...(view === null ? {} : { lessonId: view.lesson.id, kinds: view.lesson.kinds }),
      rule: rule.trim(),
      why: why.trim(),
      role,
      projectId: projectId === EVERY_PROJECT ? null : projectId,
    });
  }

  return (
    <Dialog
      title={view === null ? "Write a lesson" : "Edit the lesson"}
      description={
        measured
          ? "New words start the comparison again, because the results belong to the old ones."
          : "A lesson you write is used at once. You can put it on trial later."
      }
      onDismiss={onDismiss}
      footer={
        <>
          <Button variant="ghost" onClick={onDismiss}>
            Cancel
          </Button>
          <Button
            variant="primary"
            type="submit"
            form="playbook-lesson-form"
            disabled={busy || rule.trim() === ""}
          >
            Save lesson
          </Button>
        </>
      }
    >
      <form className="playbook-form" id="playbook-lesson-form" onSubmit={submit}>
        <Input
          label="Lesson"
          help="One instruction: what to do, and when."
          placeholder="Read every caller before you change it."
          maxLength={LESSON_RULE_MAX}
          value={rule}
          onChange={(event) => setRule(event.target.value)}
        />
        <Input
          label="Why (optional)"
          maxLength={LESSON_WHY_MAX}
          value={why}
          onChange={(event) => setWhy(event.target.value)}
        />
        <Select
          label="Who follows it"
          value={role}
          disabled={view?.lesson.status === "trial"}
          onChange={(event) => setRole(event.target.value === "planner" ? "planner" : "builder")}
        >
          <option value="builder">Builders, who do the tasks</option>
          <option value="planner">The planner, who splits the goal</option>
        </Select>
        <Select
          label="Where"
          value={projectId}
          onChange={(event) => setProjectId(event.target.value)}
        >
          <option value={EVERY_PROJECT}>Every project</option>
          {projects.map((project) => (
            <option value={project.id} key={project.id}>
              {project.name}
            </option>
          ))}
        </Select>
      </form>
    </Dialog>
  );
}
