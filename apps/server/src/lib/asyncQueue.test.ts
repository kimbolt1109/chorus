import { describe, expect, it } from "vitest";

import { AsyncQueue } from "./asyncQueue.js";

async function collect<T>(source: AsyncIterable<T>): Promise<T[]> {
  const values: T[] = [];
  for await (const value of source) values.push(value);
  return values;
}

describe("AsyncQueue", () => {
  it("yields values pushed before the consumer starts, in order", async () => {
    const queue = new AsyncQueue<number>();
    queue.push(1);
    queue.push(2);
    queue.end();
    expect(await collect(queue)).toEqual([1, 2]);
  });

  it("wakes a waiting consumer when a value is pushed", async () => {
    const queue = new AsyncQueue<string>();
    const iterator = queue[Symbol.asyncIterator]();
    const pending = iterator.next();
    queue.push("late");
    expect(await pending).toEqual({ value: "late", done: false });
  });

  it("finishes a waiting consumer when the queue ends", async () => {
    const queue = new AsyncQueue<string>();
    const iterator = queue[Symbol.asyncIterator]();
    const pending = iterator.next();
    queue.end();
    expect((await pending).done).toBe(true);
  });

  it("rejects the pending iteration when the queue ends with an error", async () => {
    const queue = new AsyncQueue<string>();
    const iterator = queue[Symbol.asyncIterator]();
    const pending = iterator.next();
    queue.end(new Error("boom"));
    await expect(pending).rejects.toThrow("boom");
  });

  it("delivers buffered values before rejecting with the end error", async () => {
    const queue = new AsyncQueue<number>();
    queue.push(1);
    queue.end(new Error("boom"));
    const iterator = queue[Symbol.asyncIterator]();
    expect(await iterator.next()).toEqual({ value: 1, done: false });
    await expect(iterator.next()).rejects.toThrow("boom");
    expect((await iterator.next()).done).toBe(true);
  });

  it("answers next calls made before any settles in call order", async () => {
    const queue = new AsyncQueue<number>();
    const iterator = queue[Symbol.asyncIterator]();
    const first = iterator.next();
    const second = iterator.next();
    queue.push(1);
    queue.push(2);
    queue.end();
    expect(await first).toEqual({ value: 1, done: false });
    expect(await second).toEqual({ value: 2, done: false });
    expect((await iterator.next()).done).toBe(true);
  });

  it("rejects only the first of several pending next calls when the queue ends with an error", async () => {
    const queue = new AsyncQueue<number>();
    const iterator = queue[Symbol.asyncIterator]();
    const first = iterator.next();
    const second = iterator.next();
    queue.end(new Error("boom"));
    await expect(first).rejects.toThrow("boom");
    expect((await second).done).toBe(true);
  });

  it("finishes every pending next call when the consumer abandons the iteration", async () => {
    const queue = new AsyncQueue<number>();
    const iterator = queue[Symbol.asyncIterator]();
    const first = iterator.next();
    const second = iterator.next();
    await iterator.return?.();
    expect((await first).done).toBe(true);
    expect((await second).done).toBe(true);
  });

  it("ignores values pushed after the queue ended", async () => {
    const queue = new AsyncQueue<number>();
    queue.push(1);
    queue.end();
    queue.push(2);
    expect(await collect(queue)).toEqual([1]);
  });

  it("keeps the first end and ignores a later one", async () => {
    const queue = new AsyncQueue<number>();
    queue.end();
    queue.end(new Error("ignored"));
    expect(await collect(queue)).toEqual([]);
  });

  it("reports ended as soon as end is called", () => {
    const queue = new AsyncQueue<number>();
    expect(queue.ended).toBe(false);
    queue.push(1);
    queue.end();
    expect(queue.ended).toBe(true);
  });

  it("throws when a second consumer asks for an iterator", () => {
    const queue = new AsyncQueue<number>();
    queue[Symbol.asyncIterator]();
    expect(() => queue[Symbol.asyncIterator]()).toThrow("single consumer");
  });

  it("stops accepting values when the consumer breaks out of the loop", async () => {
    const queue = new AsyncQueue<number>();
    queue.push(1);
    queue.push(2);
    for await (const value of queue) {
      expect(value).toBe(1);
      break;
    }
    expect(queue.ended).toBe(true);
    queue.push(3);
  });
});
