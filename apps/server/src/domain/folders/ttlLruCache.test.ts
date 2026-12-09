import { describe, expect, it } from "vitest";

import { TtlLruCache } from "./ttlLruCache.js";

function makeCache(maxEntries: number) {
  const clock = { now: 0 };
  const cache = new TtlLruCache<string>({ maxEntries, ttlMs: 30_000, now: () => clock.now });
  return { cache, clock };
}

describe("TtlLruCache", () => {
  it("forgets an entry after the time to live", () => {
    const { cache, clock } = makeCache(10);
    cache.set("a", "one");
    clock.now = 29_999;
    expect(cache.get("a")).toBe("one");
    clock.now = 30_000;
    expect(cache.get("a")).toBeUndefined();
    expect(cache.size).toBe(0);
  });

  it("drops the entry used longest ago when it is full", () => {
    const { cache } = makeCache(2);
    cache.set("a", "1");
    cache.set("b", "2");
    cache.get("a");
    cache.set("c", "3");
    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("a")).toBe("1");
    expect(cache.get("c")).toBe("3");
    expect(cache.size).toBe(2);
  });

  it("restarts the clock when a key is set again", () => {
    const { cache, clock } = makeCache(5);
    cache.set("a", "old");
    clock.now = 20_000;
    cache.set("a", "new");
    clock.now = 45_000;
    expect(cache.get("a")).toBe("new");
  });
});
