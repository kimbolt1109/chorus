import type { ThreadServicePort } from "@/domain/threads/threadPorts.js";

/** The same thread service with another way to run a team turn. */
export function overrideTeamTurns(
  threads: ThreadServicePort,
  runTeamTurn: ThreadServicePort["runTeamTurn"],
): ThreadServicePort {
  return new Proxy(threads, {
    get(target, property) {
      if (property === "runTeamTurn") return runTeamTurn;
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? (value.bind(target) as unknown) : value;
    },
  });
}
