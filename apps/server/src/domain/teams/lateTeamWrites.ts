import { StoreRefusedError } from "@/domain/persistence/storeRefused.js";
import type { Logger } from "@/lib/logger.js";

const FIRST_RETRY_MS = 1_000;
const LONGEST_RETRY_MS = 15_000;

interface KeptWrite {
  /** Makes the write and answers who asked for it; throws when it is refused again. */
  attempt: () => void;
  drop: (error: unknown) => void;
}

/**
 * The writes of team runs that nobody would make a second time: how a turn, a review round or a run
 * ended, and what the owner is told. One that the store refuses for now, as on a full disk, is kept
 * and made again until it is taken. They keep their order.
 */
export class LateTeamWrites {
  private readonly kept: KeptWrite[] = [];
  private refusal: StoreRefusedError | null = null;
  private sinceMs = 0;
  private waitMs = FIRST_RETRY_MS;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;

  constructor(private readonly logger: Logger) {}

  /**
   * Makes a write, at once if the store takes it. It has to be a single transaction, since it can run
   * more than once. Rejects with any other error, and with the refusal when `signal` aborts first.
   */
  make<T>(write: () => T, signal?: AbortSignal): Promise<T> {
    if (this.kept.length === 0) {
      try {
        return Promise.resolve(write());
      } catch (error) {
        const isKept = error instanceof StoreRefusedError && !this.stopped && !signal?.aborted;
        if (!isKept) return Promise.reject(error);
        this.begin(error);
      }
    } else if (signal?.aborted === true) {
      return Promise.reject(this.refusal);
    }
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => {
        this.remove(entry);
        reject(this.refusal);
      };
      const answered = () => signal?.removeEventListener("abort", onAbort);
      const entry: KeptWrite = {
        attempt: () => {
          resolve(write());
          answered();
        },
        drop: (error) => {
          reject(error);
          answered();
        },
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.kept.push(entry);
      this.schedule();
    });
  }

  /** Makes the kept writes one last time; those refused again are lost. */
  stop(): void {
    this.stopped = true;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.replay();
    const lost = this.kept.splice(0);
    if (lost.length === 0) return;
    this.logger.error("writes of team runs were lost", {
      count: lost.length,
      error: this.refusal,
    });
    for (const { drop } of lost) drop(this.refusal);
  }

  private begin(refusal: StoreRefusedError): void {
    this.logger.error("a team run cannot be saved now, and is tried again", { error: refusal });
    this.refusal = refusal;
    this.sinceMs = Date.now();
    this.waitMs = FIRST_RETRY_MS;
  }

  private schedule(): void {
    if (this.timer !== null || this.stopped || this.kept.length === 0) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.replay();
      this.waitMs = Math.min(this.waitMs * 2, LONGEST_RETRY_MS);
      this.schedule();
    }, this.waitMs);
    this.timer.unref();
  }

  private replay(): void {
    if (this.kept.length === 0) return;
    for (let next = this.kept[0]; next !== undefined; next = this.kept[0]) {
      try {
        next.attempt();
      } catch (error) {
        if (error instanceof StoreRefusedError) {
          this.refusal = error;
          return;
        }
        next.drop(error);
      }
      this.remove(next);
    }
    this.logger.info("team runs could be saved again", { lateMs: Date.now() - this.sinceMs });
  }

  private remove(entry: KeptWrite): void {
    const index = this.kept.indexOf(entry);
    if (index >= 0) this.kept.splice(index, 1);
  }
}
