import type { ModelRef } from "../../provider/models.js";
import { profileHeadroom, type RoutingContext } from "../routing.js";

/** True when no pref can serve now or later without quota resetting or the user re-enabling it. */
export function allPrefsDepleted(prefs: ModelRef[], ctx: RoutingContext): boolean {
  return prefs.every((ref) => {
    const headroom = profileHeadroom(ref.profileId, ctx, ref.model);
    return headroom === "exhausted" || headroom === "disabled";
  });
}
