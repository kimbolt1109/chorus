import { ConflictError, type TeamAction } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { TaskClaims } from "./taskClaims.js";

describe("TaskClaims", () => {
  it("refuses a second change of one task until the first has ended", async () => {
    const claims = new TaskClaims();
    let end = (): void => undefined;
    const first = claims.hold("run", "a", () => new Promise<void>((resolve) => (end = resolve)));

    const second = claims.hold("run", "a", async () => "never");
    await expect(second).rejects.toThrow(ConflictError);
    await expect(claims.hold("run", "b", async () => "other task")).resolves.toBe("other task");
    await expect(claims.hold("run-2", "a", async () => "other run")).resolves.toBe("other run");

    end();
    await first;
    await expect(claims.hold("run", "a", async () => "again")).resolves.toBe("again");
  });

  it("lets go of the task when the change fails", async () => {
    const claims = new TaskClaims();

    await expect(
      claims.hold("run", "a", () => Promise.reject(new Error("could not remove the folder"))),
    ).rejects.toThrow("could not remove the folder");

    expect(claims.has("run", "a")).toBe(false);
  });

  it("waits for the changes of the asked run only", async () => {
    const claims = new TaskClaims();
    let end = (): void => undefined;
    let waited = false;
    const change = claims.hold("run", "a", () => new Promise<void>((resolve) => (end = resolve)));
    await claims.released("run-2");
    const released = claims.released("run").then(() => {
      waited = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(waited).toBe(false);

    end();
    await Promise.all([change, released]);

    expect(waited).toBe(true);
  });

  it("keeps the scheduler from starting or merging a claimed task", async () => {
    const claims = new TaskClaims();
    const actions: TeamAction[] = [
      { type: "merge_task", taskId: "a" },
      { type: "merge_task", taskId: "b" },
      { type: "start_integration" },
    ];
    await claims.hold("run", "a", async () => {
      expect(claims.withoutClaimed("run", actions)).toEqual([actions[1], actions[2]]);
    });
    expect(claims.withoutClaimed("run", actions)).toEqual(actions);
  });
});
