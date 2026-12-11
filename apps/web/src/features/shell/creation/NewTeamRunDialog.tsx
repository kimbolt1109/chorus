import { useId, useMemo, useState } from "react";
import type { ShellSnapshot } from "@chorus/core";

import { navigate } from "@/features/routing/routes";
import { usePreferences } from "@/features/sync/usePreferences";
import { useRpc } from "@/features/sync/useRpc";
import { Select } from "@/ui/controls/Select";

import { CreationDialog } from "./CreationDialog";
import { initialTeamChoice, teamChoices, teamOptionsFor } from "./teamChoices";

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
  const { preferences } = usePreferences();
  const [projectId, setProjectId] = useState(preferredProjectId);
  const [teamId, setTeamId] = useState<string | null>(null);
  const [goal, setGoal] = useState("");
  const goalId = useId();
  const projects = shell?.projects ?? [];
  const project = projects.find(({ id }) => id === projectId) ?? projects[0];
  const choices = useMemo(
    () => teamChoices(preferences, shell?.providers ?? []),
    [preferences, shell?.providers],
  );
  const choice = choices.find((candidate) => candidate.id === teamId) ?? initialTeamChoice(choices);

  return (
    <CreationDialog
      title="New team run"
      description={project ? undefined : "Add a project to start a team run."}
      submitLabel="Create team run"
      pendingLabel="Creating team run…"
      canSubmit={Boolean(project && goal.trim() && choice.reason === null)}
      create={() => {
        if (!project) return Promise.reject(new Error("Choose a project."));
        const options =
          choice.group === null ? null : teamOptionsFor(choice, preferences.teamDefaults);
        return client.call("teams.create", {
          projectId: project.id,
          goal: goal.trim(),
          ...(options === null ? {} : { options }),
        });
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
          <Select
            label="Team"
            value={choice.id}
            onChange={(event) => setTeamId(event.target.value)}
          >
            {choices.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {candidate.label}
              </option>
            ))}
          </Select>
          {choice.reason !== null && <p className="field__help">{choice.reason}</p>}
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
