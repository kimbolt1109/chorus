import { core } from "./core.mjs";
import { CompareError } from "./errors.mjs";
import { createWorkFolder, removeWorkFolder } from "./grading.mjs";
import { startUriel } from "./uriel-app.mjs";

/** Registers the plan's accounts and reads which models each account the group uses can run. */
export async function prepareAccounts(uriel, plan) {
  for (const profile of plan.profiles) await uriel.rpc("providers.saveProfile", { profile });
  const profileIds = new Set(core.teamModels(plan.group).map((model) => model.profileId));
  return Promise.all(
    [...profileIds].map((profileId) => uriel.rpc("providers.probe", { profileId })),
  );
}

/**
 * Whether the group's accounts can start work now. Throws when the group cannot work as a team.
 *
 * @returns {Promise<string | null>} why they cannot, to follow "Stopped"; null when they can
 */
export async function checkAccounts(run) {
  const { plan } = run;
  const dir = createWorkFolder();
  try {
    const uriel = await startUriel({
      dir,
      env: run.env,
      ...(run.dryRun === null ? {} : { replayScenarios: [] }),
    });
    try {
      const probed = await prepareAccounts(uriel, plan);
      const { canRunTeam, teamReason } = core.describeGroup(plan.group, probed);
      if (!canRunTeam) throw new CompareError(`The group cannot work as a team. ${teamReason}`);
      const entries = await Promise.all(
        probed.map((entry) =>
          entry.capabilities.reportsQuota
            ? uriel
                .rpc("providers.refreshQuota", { profileId: entry.profile.id })
                .catch(() => entry)
            : entry,
        ),
      );
      const stops = core.quotaStops(plan.group, entries);
      return stops.length === 0 ? null : `to keep some of your quota: ${stops.join("; ")}`;
    } finally {
      await uriel.close();
    }
  } finally {
    removeWorkFolder(dir);
  }
}
