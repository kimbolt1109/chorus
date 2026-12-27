import { setTimeout as sleep } from "node:timers/promises";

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

const QUOTA_TRIES = 3;
const QUOTA_PAUSE_MS = 5_000;

/**
 * The accounts with their quota read anew. A tool that is offline gives none at all, just like one
 * that has no quota to report, so an account that should report one is asked again.
 */
export async function readQuotas(uriel, entries, { pauseMs = QUOTA_PAUSE_MS } = {}) {
  const read = async (entry) => {
    if (!entry.capabilities.reportsQuota) return entry;
    const params = { profileId: entry.profile.id };
    for (let tries = 1; tries <= QUOTA_TRIES; tries += 1) {
      if (tries > 1) await sleep(pauseMs);
      const answer = await uriel.rpc("providers.refreshQuota", params).catch(() => entry);
      if (answer.quota !== null) return answer;
    }
    return entry;
  };
  return Promise.all(entries.map(read));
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
      const entries = await readQuotas(uriel, probed);
      const unread = core.unreadQuotas(plan.group, entries);
      if (unread.length > 0) {
        return `because the used quota of ${unread.join(" and ")} could not be read, so the usage cutoff cannot be kept`;
      }
      const stops = core.quotaStops(plan.group, entries);
      return stops.length === 0 ? null : `to keep some of your quota: ${stops.join("; ")}`;
    } finally {
      await uriel.close();
    }
  } finally {
    removeWorkFolder(dir);
  }
}
