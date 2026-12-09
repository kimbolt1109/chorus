import { compileGroup, type Council } from "@chorus/core";
import { useState } from "react";

import { navigate } from "@/features/routing/routes";
import { usePreferences } from "@/features/sync/usePreferences";
import { useRpc } from "@/features/sync/useRpc";
import { useToast } from "@/ui/overlays/useToast";

import { decisionGoalText, teamGroupFor } from "./councilActions";

/**
 * "Start a team run": a run in the council's project whose goal is the question and the decision,
 * run by the council's group (else the default group), then open it.
 */
export function useStartTeamRun(council: Council) {
  const { client } = useRpc();
  const { preferences } = usePreferences();
  const toast = useToast();
  const [starting, setStarting] = useState(false);

  async function start() {
    const goal = decisionGoalText(council);
    const projectId = council.projectId;
    if (goal === null || projectId === null || starting) return;
    const group = teamGroupFor(council, preferences.groups, preferences.defaultGroupId);
    setStarting(true);
    try {
      const run = await client.call("teams.create", {
        projectId,
        goal,
        ...(group === undefined ? {} : { options: compileGroup(group) }),
      });
      navigate(`/team/${encodeURIComponent(run.id)}`);
    } catch (failure) {
      toast({
        kind: "danger",
        title: "Could not start a team run",
        message: failure instanceof Error ? failure.message : "Try again.",
      });
    } finally {
      setStarting(false);
    }
  }

  return { start, starting };
}
