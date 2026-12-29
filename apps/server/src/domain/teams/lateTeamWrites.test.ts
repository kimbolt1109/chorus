import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { StoreRefusedError } from "@/domain/persistence/storeRefused.js";
import { getLogger } from "@/lib/logger.js";

import { LateTeamWrites } from "./lateTeamWrites.js";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** A store that takes nothing while it is full. */
function setup() {
  const store = { isFull: false, made: [] as string[] };
  const late = new LateTeamWrites(getLogger("test"));
  const write = (text: string) => () => {
    if (store.isFull) throw new StoreRefusedError("full");
    store.made.push(text);
    return text;
  };
  return { store, late, write };
}

describe("LateTeamWrites", () => {
  it("makes a write before it returns when the store takes it", async () => {
    const { store, late, write } = setup();

    const made = late.make(write("one"));

    expect(store.made).toEqual(["one"]);
    await expect(made).resolves.toBe("one");
  });

  it("makes refused writes in their order as soon as there is room", async () => {
    const { store, late, write } = setup();
    store.isFull = true;
    const one = late.make(write("one"));
    const two = late.make(write("two"));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(store.made).toEqual([]);

    store.isFull = false;
    const three = late.make(write("three"));
    expect(store.made).toEqual([]);
    await vi.advanceTimersByTimeAsync(15_000);

    expect(store.made).toEqual(["one", "two", "three"]);
    await expect(Promise.all([one, two, three])).resolves.toEqual(["one", "two", "three"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("throws any other error to whoever made the write, and goes on with the rest", async () => {
    const { store, late, write } = setup();
    const broken = () => {
      write("x")();
      throw new Error("no such run");
    };
    await expect(late.make(broken)).rejects.toThrow("no such run");

    store.isFull = true;
    const later = expect(late.make(broken)).rejects.toThrow("no such run");
    const next = late.make(write("next"));
    store.isFull = false;
    await vi.advanceTimersByTimeAsync(1_000);

    await later;
    await expect(next).resolves.toBe("next");
  });

  it("makes a write that another one asks for after those that waited longer", async () => {
    const { store, late, write } = setup();
    store.isFull = true;
    const all = [
      late.make(() => {
        write("pass")();
        all.push(late.make(write("end of pass")));
      }),
      late.make(write("notice")),
    ] as Array<Promise<unknown>>;
    store.isFull = false;
    await vi.advanceTimersByTimeAsync(1_000);

    await Promise.all(all);
    expect(store.made).toEqual(["pass", "notice", "end of pass"]);
  });

  it("drops a write that nobody wants any more", async () => {
    const { store, late, write } = setup();
    const run = new AbortController();
    store.isFull = true;
    const one = late.make(write("one"), run.signal);
    const two = late.make(write("two"));

    run.abort();
    await expect(one).rejects.toBeInstanceOf(StoreRefusedError);
    await expect(late.make(write("three"), run.signal)).rejects.toBeInstanceOf(StoreRefusedError);
    store.isFull = false;
    await vi.advanceTimersByTimeAsync(1_000);

    await two;
    expect(store.made).toEqual(["two"]);
  });

  it("tries once more when it stops, and keeps nothing afterwards", async () => {
    const { store, late, write } = setup();
    store.isFull = true;
    const saved = late.make(write("saved"));
    store.isFull = false;
    late.stop();
    await expect(saved).resolves.toBe("saved");

    store.isFull = true;
    await expect(late.make(write("lost"))).rejects.toBeInstanceOf(StoreRefusedError);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects what it could not save by the time it stops", async () => {
    const { store, late, write } = setup();
    store.isFull = true;
    const lost = expect(late.make(write("lost"))).rejects.toBeInstanceOf(StoreRefusedError);
    late.stop();
    await lost;
    expect(vi.getTimerCount()).toBe(0);
  });
});
