import type { ModelRef } from "@chorus/core";

import type {
  CouncilTurnRequest,
  CouncilTurnResult,
  CouncilTurnRunner,
} from "@/domain/council/councilPorts.js";

/** How many council turns run at once on a profile that does not say. */
export const DEFAULT_COUNCIL_TURNS_PER_PROFILE = 2;

export interface ProfileGatedTurnRunnerDeps {
  readonly inner: CouncilTurnRunner;
  /** Read each time a turn asks for a place, so a change to the profile applies at once. */
  readonly limitFor: (profileId: string) => number;
}

interface Waiter {
  readonly grant: () => void;
}

interface Lane {
  active: number;
  readonly waiting: Waiter[];
}

/**
 * Lets at most `limitFor(profileId)` council turns run at once on one provider profile, so a
 * council with many seats on one account queues instead of opening every session together.
 * Turns for different profiles never wait for each other. Waiting turns start in arrival order.
 */
export class ProfileGatedTurnRunner implements CouncilTurnRunner {
  private readonly lanes = new Map<string, Lane>();

  constructor(private readonly deps: ProfileGatedTurnRunnerDeps) {}

  async runTurn(request: CouncilTurnRequest): Promise<CouncilTurnResult> {
    const release = await this.acquire(request.model.profileId, request.signal);
    try {
      return await this.deps.inner.runTurn(request);
    } finally {
      release();
    }
  }

  canResume(model: ModelRef): boolean {
    return this.deps.inner.canResume?.(model) === true;
  }

  private acquire(profileId: string, signal: AbortSignal | undefined): Promise<() => void> {
    if (signal?.aborted === true) return Promise.reject(cancelledError());
    const lane = this.laneOf(profileId);
    if (lane.active < this.limitOf(profileId)) {
      lane.active += 1;
      return Promise.resolve(this.releaserFor(profileId, lane));
    }

    return new Promise<() => void>((resolve, reject) => {
      const onAbort = (): void => {
        const index = lane.waiting.indexOf(waiter);
        if (index >= 0) lane.waiting.splice(index, 1);
        this.dropIfIdle(profileId, lane);
        reject(cancelledError());
      };
      const waiter: Waiter = {
        grant: () => {
          signal?.removeEventListener("abort", onAbort);
          resolve(this.releaserFor(profileId, lane));
        },
      };
      lane.waiting.push(waiter);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  private releaserFor(profileId: string, lane: Lane): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      lane.active -= 1;
      this.admitWaiting(profileId, lane);
      this.dropIfIdle(profileId, lane);
    };
  }

  private admitWaiting(profileId: string, lane: Lane): void {
    while (lane.waiting.length > 0 && lane.active < this.limitOf(profileId)) {
      const next = lane.waiting.shift();
      if (next === undefined) break;
      lane.active += 1;
      next.grant();
    }
  }

  private laneOf(profileId: string): Lane {
    let lane = this.lanes.get(profileId);
    if (lane === undefined) {
      lane = { active: 0, waiting: [] };
      this.lanes.set(profileId, lane);
    }
    return lane;
  }

  private dropIfIdle(profileId: string, lane: Lane): void {
    if (lane.active === 0 && lane.waiting.length === 0 && this.lanes.get(profileId) === lane) {
      this.lanes.delete(profileId);
    }
  }

  private limitOf(profileId: string): number {
    const limit = this.deps.limitFor(profileId);
    return Number.isInteger(limit) && limit >= 1 ? limit : DEFAULT_COUNCIL_TURNS_PER_PROFILE;
  }
}

function cancelledError(): Error {
  const error = new Error("The council turn was cancelled");
  error.name = "AbortError";
  return error;
}
