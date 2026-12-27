import type { ModelRef } from "../../provider/models.js";
import { pickAssignee, type RoutingContext, withSessionReserved } from "../routing.js";
import type { PlannedTask } from "../teamPlan.js";
import { countPlaces } from "./depletion.js";

/** The worker sessions a topology asks for. */
export function workerCount(planned: PlannedTask): number {
  switch (planned.topology) {
    case "solo":
      return 1;
    case "pipeline":
      return 1;
    case "best_of_n":
      return planned.n ?? 2;
    case "debate":
      return 2;
  }
}

/** Fewest workers that still make the topology meaningful: a comparison needs two sides. */
export function minimumWorkers(planned: PlannedTask): number {
  return planned.topology === "solo" || planned.topology === "pipeline" ? 1 : 2;
}

/**
 * Most sessions the preferences could ever run at once: those that the accounts which are not out of
 * quota or disabled have places for, capped by the run's parallelism.
 */
export function staffingCeiling(
  prefs: ModelRef[],
  ctx: RoutingContext,
  maxParallel: number,
): number {
  return Math.min(maxParallel, countPlaces(prefs, ctx));
}

/** The same if every enabled account had quota: what waiting for resets can lead to at best. */
export function ceilingWithQuota(
  prefs: ModelRef[],
  ctx: RoutingContext,
  maxParallel: number,
): number {
  return staffingCeiling(prefs, { ...ctx, quota: {}, limits: [] }, maxParallel);
}

/** Picks up to `count` workers, putting each on a profile the earlier ones are not on when it can. */
export function pickWorkers(prefs: ModelRef[], count: number, ctx: RoutingContext): ModelRef[] {
  const picked: ModelRef[] = [];
  let current = ctx;
  while (picked.length < count) {
    const ref = pickAssignee(
      prefs,
      current,
      picked.map((worker) => worker.profileId),
    );
    if (!ref) break;
    picked.push(ref);
    current = withSessionReserved(current, ref.profileId);
  }
  return picked;
}

/** `of` is the number of workers actually staffed, which can be below the planned n. */
export function variantFor(planned: PlannedTask, index: number, of: number) {
  switch (planned.topology) {
    case "solo":
      return null;
    case "pipeline":
      return null;
    case "best_of_n":
      return { index, of, mode: "attempt" as const };
    case "debate":
      return { index, of, mode: "proposal" as const };
  }
}
