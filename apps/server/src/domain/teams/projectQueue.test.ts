import { describe, expect, it } from "vitest";

import { ProjectQueue } from "./projectQueue.js";

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("ProjectQueue", () => {
  it("starts the next work in a project only when the one before it has ended", async () => {
    const queue = new ProjectQueue();
    const gate = deferred();
    const seen: string[] = [];
    const first = queue.run("/repo", async () => {
      seen.push("first starts");
      await gate.promise;
      seen.push("first ends");
    });
    const second = queue.run("/repo", async () => {
      seen.push("second starts");
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(seen).toEqual(["first starts"]);

    gate.resolve();
    await Promise.all([first, second]);

    expect(seen).toEqual(["first starts", "first ends", "second starts"]);
  });

  it("goes on after a failure, which only the failed work's caller sees", async () => {
    const queue = new ProjectQueue();
    const failed = queue.run("/repo", () => Promise.reject(new Error("no")));
    const next = queue.run("/repo", async () => "done");

    await expect(failed).rejects.toThrow("no");
    await expect(next).resolves.toBe("done");
  });

  it("does not make one project wait for another", async () => {
    const queue = new ProjectQueue();
    const gate = deferred();
    const slow = queue.run("/one", () => gate.promise);

    await expect(queue.run("/two", async () => "done")).resolves.toBe("done");

    gate.resolve();
    await slow;
  });
});
