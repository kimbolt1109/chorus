import type { Failure } from "@chorus/core";
import { describe, expect, it } from "vitest";

import type { TeamTurnOutcome, ThreadServicePort } from "@/domain/threads/threadPorts.js";

import { TRY_AGAIN, waitOutOutages } from "./outageRetry.js";
import { nextCrashWaitMs, nextWaitMs, ProviderOutages } from "./providerOutages.js";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const OVERLOADED: Failure = {
  class: "provider_error",
  message: "overloaded",
  retryable: true,
  outage: true,
};
const LOST: Failure = { class: "transport_error", message: "no answer", retryable: true };
const REFUSED: Failure = { class: "validation_error", message: "bad model", retryable: false };

/** Time that passes only when everybody waits, so a night of outage takes no time at all. */
class FakeClock {
  now = 0;
  private readonly timers: { at: number; wake: () => void }[] = [];

  sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
    new Promise((resolve) => {
      const timer = { at: this.now + ms, wake: resolve };
      this.timers.push(timer);
      signal?.addEventListener("abort", () => {
        if (this.timers.includes(timer)) this.timers.splice(this.timers.indexOf(timer), 1);
        resolve();
      });
    });

  /** Lets time pass up to `until`, waking whoever is due on the way. */
  async runTo(until: number): Promise<void> {
    for (;;) {
      await settle();
      const due = this.timers.filter(({ at }) => at <= until).sort((a, b) => a.at - b.at)[0];
      if (due === undefined) break;
      this.timers.splice(this.timers.indexOf(due), 1);
      this.now = due.at;
      due.wake();
    }
    this.now = until;
  }
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
}

function outcome(failure: Failure | null): TeamTurnOutcome {
  const status = failure === null ? "completed" : "failed";
  return { runId: "r", status, finalText: "", failure, tokens: null };
}

interface Try {
  at: number;
  thread: string;
  text: string;
}

/** One account "p" that is out for `outageMs`, with threads that work on it. */
function setup(answer: (now: number, thread: string) => Failure | null) {
  const clock = new FakeClock();
  const tries: Try[] = [];
  const log: string[] = [];
  const seats = new Map<string, boolean>();
  const outages = new ProviderOutages({
    sleep: clock.sleep,
    now: () => clock.now,
    random: () => 0.5,
    onEnd: (profileId) => log.push(`${clock.now / MINUTE} end ${profileId}`),
  });
  const inner = {
    runTeamTurn: async (thread: string, input: { text: string }) => {
      tries.push({ at: clock.now, thread, text: input.text });
      return outcome(answer(clock.now, thread));
    },
    restThreadSession: async (thread: string) => {
      log.push(`${clock.now / SECOND} rest ${thread}`);
      return true;
    },
  } as unknown as ThreadServicePort;
  const threads = waitOutOutages(inner, outages, {
    profileOf: () => "p",
    now: () => clock.now,
    onFirstWait: (thread) => log.push(`${clock.now / SECOND} soon ${thread}`),
    onLongWait: (thread, { isAlone, nextTryAt }) =>
      log.push(`long ${thread}${isAlone ? " alone" : ""} until ${nextTryAt / MINUTE}`),
    onOver: (thread) => log.push(`over ${thread}`),
  });
  const seatOf = (thread: string) => ({
    leave: () => void seats.set(thread, false),
    isFree: () => true,
    take: async () => void seats.set(thread, true),
  });
  const start = (thread: string, signal?: AbortSignal) => {
    seats.set(thread, true);
    return threads.runTeamTurn(
      thread,
      { text: `do ${thread}`, attachments: [] },
      { signal, seat: seatOf(thread) },
    );
  };
  return { clock, tries, log, seats, outages, start, threads };
}

const outFor = (ms: number) => (now: number) => (now < ms ? OVERLOADED : null);
const minutes = (tries: Try[]) => tries.map(({ at }) => Math.round((at / MINUTE) * 100) / 100);

describe("nextWaitMs", () => {
  it("waits 10 s, a minute, 5 minutes until 2 hours, then 15 minutes until 8 hours", () => {
    expect(nextWaitMs(0, 0, 0.5)).toBe(10 * SECOND);
    expect(nextWaitMs(1, 10 * SECOND, 0.5)).toBe(MINUTE);
    expect(nextWaitMs(2, 70 * SECOND, 0.5)).toBe(5 * MINUTE);
    expect(nextWaitMs(20, 2 * HOUR - 1, 0.5)).toBe(5 * MINUTE);
    expect(nextWaitMs(26, 2 * HOUR, 0.5)).toBe(15 * MINUTE);
    expect(nextWaitMs(50, 8 * HOUR - 15 * MINUTE, 0.5)).toBe(15 * MINUTE);
    expect(nextWaitMs(50, 8 * HOUR - 14 * MINUTE, 0.5)).toBeNull();
  });

  it("moves each wait by up to a fifth, so that not everybody comes back at once", () => {
    expect(nextWaitMs(1, 0, 0)).toBe(48 * SECOND);
    expect(nextWaitMs(1, 0, 1)).toBe(72 * SECOND);
  });
});

describe("nextCrashWaitMs", () => {
  it("waits 10 s, 1, 5, 10 and 15 minutes, and then no more", () => {
    const waits = [0, 1, 2, 3, 4, 5].map((crashes) => nextCrashWaitMs(crashes, 0.5));
    expect(waits).toEqual([10 * SECOND, MINUTE, 5 * MINUTE, 10 * MINUTE, 15 * MINUTE, null]);
    expect(nextCrashWaitMs(1, 1)).toBe(72 * SECOND);
  });
});

describe("a turn during an outage", () => {
  it("is tried at the planned times until the provider answers", async () => {
    const rig = setup(outFor(20 * MINUTE));
    const done = rig.start("a");
    await rig.clock.runTo(HOUR);

    await expect(done).resolves.toMatchObject({ status: "completed" });
    expect(minutes(rig.tries)).toEqual([0, 0.17, 1.17, 6.17, 11.17, 16.17, 21.17]);
  });

  it("is given up 8 hours after the first failure, with the failure it had", async () => {
    const rig = setup(() => OVERLOADED);
    const done = rig.start("a");
    await rig.clock.runTo(12 * HOUR);

    await expect(done).resolves.toMatchObject({ status: "failed", failure: OVERLOADED });
    const last = rig.tries.at(-1)!;
    expect(last.at).toBeLessThanOrEqual(8 * HOUR);
    expect(last.at).toBeGreaterThan(8 * HOUR - 30 * MINUTE);
    // One at once, two early ones, 24 five minutes apart, 23 a quarter of an hour apart.
    expect(rig.tries.length).toBe(50);
    expect(rig.outages.isOut("p")).toBe(false);
  });

  it("sends the message again once, and only a short word when the thread already holds it", async () => {
    const rig = setup(outFor(3 * MINUTE));
    void rig.start("a");
    await rig.clock.runTo(HOUR);
    expect(rig.tries.map(({ text }) => text)).toEqual(["do a", "do a", TRY_AGAIN, TRY_AGAIN]);

    const lost = setup((now) => (now < 3 * MINUTE ? LOST : null));
    void lost.start("b");
    await lost.clock.runTo(HOUR);
    expect(new Set(lost.tries.map(({ text }) => text))).toEqual(new Set(["do b"]));
  });

  it("ends at once with a failure of another kind", async () => {
    const rig = setup((now) => (now < 2 * MINUTE ? OVERLOADED : REFUSED));
    const done = rig.start("a");
    await rig.clock.runTo(HOUR);

    await expect(done).resolves.toMatchObject({ failure: REFUSED });
    expect(minutes(rig.tries)).toEqual([0, 0.17, 1.17, 6.17]);
  });

  it("is not waited out when a reset time is known: that is a limit to wait for", async () => {
    const rig = setup(() => ({ ...OVERLOADED, resetsAt: new Date(3 * HOUR).toISOString() }));
    await rig.start("a");
    expect(rig.tries).toHaveLength(1);
  });

  it("gives up its place from the second wait on and has one again for every try", async () => {
    const rig = setup(outFor(8 * MINUTE));
    const done = rig.start("a");
    await rig.clock.runTo(5 * SECOND);
    expect(rig.seats.get("a")).toBe(true);
    await rig.clock.runTo(30 * SECOND);
    expect(rig.seats.get("a")).toBe(false);
    await rig.clock.runTo(HOUR);
    await done;
    expect(rig.seats.get("a")).toBe(true);
    expect(rig.log.filter((line) => line.includes("rest"))).toEqual([
      "10 rest a",
      "70 rest a",
      "370 rest a",
    ]);
  });

  it("tells of the first wait, and of the long ones with the time of the next try", async () => {
    const rig = setup(outFor(8 * MINUTE));
    void rig.start("a");
    await rig.clock.runTo(HOUR);
    const told = rig.log.filter((line) => !line.includes("rest"));
    const at = (seconds: number) => seconds / 60;
    expect(told).toEqual([
      "0 soon a",
      `long a until ${at(370)}`,
      `long a until ${at(670)}`,
      `${at(670)} end p`,
      "over a",
    ]);
  });

  it("stops waiting at once when the run is cancelled", async () => {
    const rig = setup(() => OVERLOADED);
    const controller = new AbortController();
    const done = rig.start("a", controller.signal);
    await rig.clock.runTo(30 * SECOND);
    controller.abort();
    await settle();

    await expect(done).resolves.toMatchObject({ failure: OVERLOADED });
    expect(rig.seats.get("a")).toBe(true);
    await rig.clock.runTo(HOUR);
    expect(rig.tries).toHaveLength(2);
  });

  it("starts the counting again after a success", async () => {
    const rig = setup((now) => (now < 30 * SECOND || now > HOUR ? OVERLOADED : null));
    await Promise.all([rig.start("a"), rig.clock.runTo(2 * MINUTE)]);
    await rig.clock.runTo(HOUR + SECOND);
    void rig.start("a");
    await rig.clock.runTo(HOUR + 30 * SECOND);
    expect(rig.tries.slice(-2).map(({ at }) => at - HOUR)).toEqual([SECOND, 11 * SECOND]);
  });
});

describe("several turns on one account", () => {
  it("make one series of tries, and all go on when one gets through", async () => {
    const rig = setup(outFor(20 * MINUTE));
    const all = [rig.start("a"), rig.start("b"), rig.start("c")];
    await rig.clock.runTo(HOUR);

    await Promise.all(all);
    const later = rig.tries.filter(({ at }) => at > 0);
    expect(minutes(later)).toEqual([0.17, 1.17, 6.17, 11.17, 16.17, 21.17, 21.17, 21.17]);
    expect(later.slice(0, 5).map(({ thread }) => thread)).toEqual(["a", "b", "c", "a", "b"]);
  });

  it("are not held up by one that fails on its own", async () => {
    const rig = setup((now, thread) => (thread === "a" || now < MINUTE ? OVERLOADED : null));
    void rig.start("a");
    const other = rig.start("b");
    await rig.clock.runTo(10 * MINUTE);

    await expect(other).resolves.toMatchObject({ status: "completed" });
  });

  it("are given up one by one when the account answers all but them", async () => {
    const rig = setup((_, thread) => (thread === "a" ? OVERLOADED : null));
    const failing = rig.start("a");
    let healthy = 0;
    for (let at = 10 * MINUTE; at <= 12 * HOUR; at += 10 * MINUTE) {
      await rig.clock.runTo(at);
      void rig.start(`b${(healthy += 1)}`);
    }
    await rig.clock.runTo(13 * HOUR);

    await expect(failing).resolves.toMatchObject({ failure: OVERLOADED });
    const tries = rig.tries.filter(({ thread }) => thread === "a").map(({ at }) => at);
    expect(tries.at(-1)).toBeLessThanOrEqual(8 * HOUR);
    expect(tries.at(-1)).toBeGreaterThan(8 * HOUR - 30 * MINUTE);
    // The one more is the try at once when the account first answered somebody else.
    expect(tries.length).toBeLessThanOrEqual(51);
    expect(rig.log.filter((line) => line.includes("soon a"))).toHaveLength(1);
    // The first of the others was in line to ask for all; after that nobody else waits.
    const others = minutes(rig.tries.filter(({ thread }) => thread !== "a")).slice(1);
    expect(others).toEqual(others.map((_, index) => (index + 2) * 10));
  });

  it("try once at once when the account answers another, and then wait on by themselves", async () => {
    const rig = setup((_, thread) => (thread === "a" ? OVERLOADED : null));
    void rig.start("a");
    await rig.clock.runTo(5 * SECOND);
    await rig.start("b");
    await rig.clock.runTo(2 * MINUTE);
    expect(rig.outages.isOut("p")).toBe(false);
    await rig.start("b");
    await rig.clock.runTo(12 * MINUTE);

    const tries = rig.tries.filter(({ thread }) => thread === "a").map(({ at }) => at / SECOND);
    expect(tries).toEqual([0, 5, 65, 365, 665]);
    expect(rig.log).toContain(`long a alone until ${365 / 60}`);
  });

  it("stop waiting by themselves at once when they are not wanted any more", async () => {
    const rig = setup((_, thread) => (thread === "a" || thread === "c" ? OVERLOADED : null));
    const controller = new AbortController();
    const turns = [rig.start("a", controller.signal), rig.start("c")];
    await rig.clock.runTo(5 * SECOND);
    await rig.start("b");
    await rig.clock.runTo(2 * MINUTE);
    controller.abort();
    rig.outages.giveUp(["c"]);
    await expect(Promise.all(turns)).resolves.toMatchObject([
      { failure: OVERLOADED },
      { failure: OVERLOADED },
    ]);
    const count = rig.tries.length;
    await rig.clock.runTo(HOUR);
    expect(rig.tries).toHaveLength(count);
  });

  it("are known to wait, by themselves or in line, until they try again or are stopped", async () => {
    const rig = setup((_, thread) => (thread === "a" || thread === "c" ? OVERLOADED : null));
    void rig.start("a");
    void rig.start("c");
    await rig.clock.runTo(2 * SECOND);
    expect(["a", "b", "c"].map((id) => rig.outages.isWaiting(id))).toEqual([true, false, true]);
    await rig.clock.runTo(5 * SECOND);
    await rig.start("b");
    await rig.clock.runTo(2 * MINUTE);
    expect(["a", "b", "c"].map((id) => rig.outages.isWaiting(id))).toEqual([true, false, true]);
    rig.outages.giveUp(["a"]);
    await rig.clock.runTo(2 * MINUTE + SECOND);
    expect(["a", "b", "c"].map((id) => rig.outages.isWaiting(id))).toEqual([false, false, true]);
  });

  it("start their first try only when the account answers again", async () => {
    const rig = setup(outFor(4 * MINUTE));
    void rig.start("a");
    await rig.clock.runTo(2 * MINUTE);
    expect(rig.outages.isOut("p")).toBe(true);
    const late = rig.start("b");
    await rig.clock.runTo(HOUR);

    await expect(late).resolves.toMatchObject({ status: "completed" });
    expect(minutes(rig.tries.filter(({ thread }) => thread === "b"))).toEqual([6.17]);
  });

  it("let another one try when the one whose turn it is was stopped", async () => {
    const rig = setup(outFor(4 * MINUTE));
    const first = rig.start("a");
    const second = rig.start("b");
    await rig.clock.runTo(2 * MINUTE);
    rig.outages.giveUp(["a"]);
    await rig.clock.runTo(HOUR);

    await expect(first).resolves.toMatchObject({ failure: OVERLOADED });
    await expect(second).resolves.toMatchObject({ status: "completed" });
  });

  it("keep the account marked until the next try, when the last one left the line", async () => {
    const rig = setup(() => OVERLOADED);
    const only = rig.start("a");
    await rig.clock.runTo(2 * MINUTE);
    rig.outages.giveUp(["a"]);
    await only;
    expect(rig.outages.isOut("p")).toBe(true);
    await rig.clock.runTo(7 * MINUTE);
    expect(rig.outages.isOut("p")).toBe(false);
    expect(rig.log.at(-1)).toContain("end p");
  });
});

describe("a turn that begins after everybody left the line", () => {
  const afterAnother = async (answer: (now: number) => Failure | null) => {
    const rig = setup(answer);
    const only = rig.start("a");
    await rig.clock.runTo(150 * MINUTE);
    rig.outages.giveUp(["a"]);
    await only;
    const count = rig.tries.length;
    void rig.start("b");
    await rig.clock.runTo(151 * MINUTE);
    return { ...rig, later: () => minutes(rig.tries.slice(count)) };
  };

  it("is tried at once, so a new run need not wait for the next try of a stopped one", async () => {
    const rig = await afterAnother(outFor(150 * MINUTE));
    expect(rig.later()).toEqual([150]);
    expect(rig.outages.isOut("p")).toBe(false);
  });

  it("takes over the waits when the provider is still out", async () => {
    const rig = await afterAnother(() => OVERLOADED);
    expect(rig.outages.isOut("p")).toBe(true);
    await rig.clock.runTo(200 * MINUTE);
    expect(rig.later()).toEqual([150, 165, 180, 195]);
  });
});

describe("a try that breaks", () => {
  it("does not leave the others in line for ever", async () => {
    const rig = setup((now, thread) => {
      if (now < 5 * SECOND) return OVERLOADED;
      if (thread === "a") throw new Error("closing");
      return null;
    });
    const first = expect(rig.start("a")).rejects.toThrow("closing");
    const second = rig.start("b");
    await rig.clock.runTo(MINUTE);

    await first;
    await expect(second).resolves.toMatchObject({ status: "completed" });
  });
});

describe("a try that is refused after long waits", () => {
  it("is over like any other, so nothing still says that it waits", async () => {
    const rig = setup((now) => {
      if (now > 2 * MINUTE) throw new Error("settings changed");
      return OVERLOADED;
    });
    const refused = expect(rig.start("a")).rejects.toThrow("settings changed");
    await rig.clock.runTo(HOUR);
    await refused;
    expect(rig.log).toContain("over a");
  });
});

describe("a turn whose agent stops by itself, which its provider did not say is an outage", () => {
  it("is tried a handful of times within about half an hour, and then given up", async () => {
    const rig = setup(() => LOST);
    const done = rig.start("a");
    await rig.clock.runTo(8 * HOUR);

    await expect(done).resolves.toMatchObject({ status: "failed", failure: LOST });
    expect(minutes(rig.tries)).toEqual([0, 0.17, 1.17, 6.17, 16.17, 31.17]);
    expect(rig.log.at(-1)).toBe("over a");
  });

  it("never closes the account, nor keeps anybody else waiting", async () => {
    const rig = setup((_, thread) => (thread === "a" ? LOST : null));
    void rig.start("a");
    for (const at of [MINUTE, 5 * MINUTE, 20 * MINUTE]) {
      await rig.clock.runTo(at);
      expect(rig.outages.unreachable()).toEqual([]);
      void rig.start(`b${at / MINUTE}`);
    }
    await rig.clock.runTo(HOUR);
    const others = rig.tries.filter(({ thread }) => thread !== "a");
    expect(minutes(others)).toEqual([1, 5, 20]);
  });

  it("lets the next one ask when it stops as it asks for all, and does not end their outage", async () => {
    const rig = setup((now, thread) => {
      if (now > 20 * MINUTE) return null;
      return thread === "a" && now > 0 ? LOST : OVERLOADED;
    });
    const all = [rig.start("a"), rig.start("b"), rig.start("c")];
    await rig.clock.runTo(5 * MINUTE);
    expect(rig.outages.isOut("p")).toBe(true);
    expect(rig.tries.slice(3, 5).map(({ at, thread }) => [at / SECOND, thread])).toEqual([
      [10, "a"],
      [10, "b"],
    ]);
    await rig.clock.runTo(HOUR);
    await expect(Promise.all(all)).resolves.toMatchObject(all.map(() => ({ status: "completed" })));
  });

  it("waits no longer once it is not wanted any more", async () => {
    const rig = setup(() => LOST);
    const controller = new AbortController();
    const stopped = rig.start("a", controller.signal);
    const givenUp = rig.start("b");
    await rig.clock.runTo(2 * MINUTE);
    controller.abort();
    rig.outages.giveUp(["b"]);

    await expect(Promise.all([stopped, givenUp])).resolves.toHaveLength(2);
    const count = rig.tries.length;
    await rig.clock.runTo(HOUR);
    expect(rig.tries).toHaveLength(count);
  });
});

describe("a turn somebody waits for", () => {
  it("is left alone: its asker is told of the failure soon", async () => {
    const rig = setup(() => OVERLOADED);
    const input = { text: "q", attachments: [] };
    const result = await rig.threads.runTeamTurn("a", input, { isAwaited: true });
    expect(result).toMatchObject({ status: "failed" });
    expect(rig.tries).toHaveLength(1);
  });
});
