import { useId, useState } from "react";
import type { ShellSnapshot } from "@chorus/core";

import { navigate } from "@/features/routing/routes";
import { useRpc } from "@/features/sync/useRpc";
import { Select } from "@/ui/controls/Select";

import { CreationDialog } from "./CreationDialog";

export function NewTeamRunDialog({
  shell,
  preferredProjectId,
  close,
}: {
  shell: ShellSnapshot | null;
  preferredProjectId?: string;
  close(): void;
}) {
  const { client } = useRpc();
  const [projectId, setProjectId] = useState(preferredProjectId);
  const [goal, setGoal] = useState("");
  const goalId = useId();
  const projects = shell?.projects ?? [];
  const project = projects.find(({ id }) => id === projectId) ?? projects[0];

  return (
    <CreationDialog
      title="New team run"
      description={project ? undefined : "Add a project to start a team run."}
      submitLabel="Create team run"
      pendingLabel="Creating team run…"
      canSubmit={Boolean(project && goal.trim())}
      create={() => {
        if (!project) return Promise.reject(new Error("Choose a project."));
        return client.call("teams.create", { projectId: project.id, goal: goal.trim() });
      }}
      onCreated={(run) => navigate("/team/" + encodeURIComponent(run.id))}
      close={close}
    >
      {project && (
        <>
          <Select
            label="Project"
            value={project.id}
            onChange={(event) => setProjectId(event.target.value)}
          >
            {projects.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </Select>
          <div className="field">
            <label className="field__label" htmlFor={goalId}>
              Goal
            </label>
            <textarea
              className="input creation-goal"
              id={goalId}
              required
              value={goal}
              onChange={(event) => setGoal(event.target.value)}
            />
          </div>
        </>
      )}
    </CreationDialog>
  );
}
