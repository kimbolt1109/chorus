import { useId, useState } from "react";
import type { ShellSnapshot } from "@chorus/core";

import { navigate } from "@/features/routing/routes";
import { usePreferences } from "@/features/sync/usePreferences";
import { useRpc } from "@/features/sync/useRpc";
import { TeamSetupFields } from "@/features/team-setup/TeamSetupFields";
import { setupToOptions, type TeamSetup } from "@/features/team-setup/teamSetup";
import { initialTeamSetup } from "@/features/team-setup/teamSetupDefaults";
import { teamSetupBlocker } from "@/features/team-setup/teamSetupReadiness";
import { Select } from "@/ui/controls/Select";

import { CreationDialog } from "./CreationDialog";

/**
 * Starts a team run: the project, the goal, then who works on it. The team is chosen here for
 * this run only; it starts from the last run's team, so a repeat run needs no changes.
 */
export function NewTeamRunDialog({
  shell,
  preferredProjectId,
  initialGoal = "",
  initialSetup,
  close,
}: {
  shell: ShellSnapshot | null;
  preferredProjectId?: string;
  initialGoal?: string;
  initialSetup?: TeamSetup;
  close(): void;
}) {
  const { client } = useRpc();
  const { preferences } = usePreferences();
  const [projectId, setProjectId] = useState(preferredProjectId);
  const [goal, setGoal] = useState(initialGoal);
  const [edited, setEdited] = useState<TeamSetup | null>(initialSetup ?? null);
  const goalId = useId();
  const projects = shell?.projects ?? [];
  const project = projects.find(({ id }) => id === projectId) ?? projects[0];
  const providers = shell?.providers ?? [];
  const setup =
    edited ??
    initialTeamSetup({
      teamRuns: shell?.teamRuns ?? [],
      teamDefaults: preferences.teamDefaults,
      providers,
    });
  const blocker = teamSetupBlocker(setup, providers);

  return (
    <CreationDialog
      title="New team run"
      description={project ? undefined : "Add a project to start a team run."}
      submitLabel="Create team run"
      pendingLabel="Creating team run…"
      canSubmit={Boolean(project && goal.trim() && blocker === null)}
      create={() => {
        if (!project) return Promise.reject(new Error("Choose a project."));
        const options = setupToOptions(setup);
        if (options === null || blocker !== null) {
          return Promise.reject(new Error(blocker ?? "Choose a lead and a builder."));
        }
        return client.call("teams.create", { projectId: project.id, goal: goal.trim(), options });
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
          <TeamSetupFields setup={setup} providers={providers} onChange={setEdited} />
          {blocker !== null && (
            <p className="field__help" role="status">
              {blocker}
            </p>
          )}
        </>
      )}
    </CreationDialog>
  );
}
