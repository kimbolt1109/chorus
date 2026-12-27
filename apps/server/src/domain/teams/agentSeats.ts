import type { TurnSeat } from "@/domain/threads/threadPorts.js";

export type SeatRole = "workers" | "reviewers" | "judges";

export interface AgentSeatsDeps {
  count: (role: SeatRole, profileId: string, by: 1 | -1) => void;
  /** Whether the run and the account may have one more session now. */
  hasRoom: (profileId: string) => boolean;
  /** An agent gave up its place, so other work may start. */
  onLeft: () => void;
}

interface Returning {
  role: SeatRole;
  profileId: string;
  seated: () => void;
}

/**
 * The places of agents that wait long for their provider. They give theirs up, and have one again
 * before their next try: the longest waiting first, and all of them before new work.
 */
export class AgentSeats {
  private readonly returning: Returning[] = [];

  constructor(private readonly deps: AgentSeatsDeps) {}

  get isAnyoneWaiting(): boolean {
    return this.returning.length > 0;
  }

  /** The place of an agent that is counted under this role and account. */
  of(role: SeatRole, profileId: string): TurnSeat {
    return {
      leave: () => {
        this.deps.count(role, profileId, -1);
        this.deps.onLeft();
      },
      isFree: () => this.deps.hasRoom(profileId),
      take: (signal) => this.take(role, profileId, signal),
    };
  }

  /** Gives places to those who wait for one; called whenever one may have come free. */
  seatReturning(): void {
    for (const agent of [...this.returning]) {
      if (this.deps.hasRoom(agent.profileId)) agent.seated();
    }
  }

  private take(role: SeatRole, profileId: string, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const seated = () => {
        signal?.removeEventListener("abort", seated);
        const index = this.returning.indexOf(agent);
        if (index >= 0) this.returning.splice(index, 1);
        this.deps.count(role, profileId, 1);
        resolve();
      };
      const agent: Returning = { role, profileId, seated };
      if (signal?.aborted === true) {
        seated();
        return;
      }
      signal?.addEventListener("abort", seated, { once: true });
      this.returning.push(agent);
      this.seatReturning();
    });
  }
}
