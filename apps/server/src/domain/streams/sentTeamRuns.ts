import type { TeamRun } from "@chorus/core";

/**
 * A team run as clients get it. The settings its folders were given are left out: only the server
 * looks at them, they can be thousands of names and digests, and a run is sent at each of its steps.
 */
export function teamRunForClients(run: TeamRun): TeamRun {
  return { ...run, givenSettings: undefined };
}
