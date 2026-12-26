import { reduceCouncil, type CouncilStatus } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { aCouncil } from "@tests/support/councils.js";

import { CouncilService, InMemoryCouncilStore } from "./councilService.js";

const STOPPED = "The server stopped during this council";

/** A council in the store of a server that has just started, with no run behind it. */
function setUp(status: CouncilStatus) {
  const store = new InMemoryCouncilStore();
  const council = aCouncil({ status });
  const [first, second] = council.seats;
  if (first === undefined || second === undefined) throw new Error("two seats expected");
  council.seats = [
    { ...first, status: "done", threadId: "s-1" },
    { ...second, status: "working" },
    { ...second, seatId: "seat-chair", label: "Chair", role: "chair" },
  ];
  store.appendEvent(council.id, { type: "council.created", council }, council);
  const service = new CouncilService({
    store,
    turnRunner: { runTurn: () => Promise.reject(new Error("no turn may run")) },
  });
  return { store, service, council };
}

describe("recoverOnStartup", () => {
  it.each(["decomposing", "answering", "cross_checking", "verifying", "deciding"] as const)(
    "ends a council that was %s, and marks the seats that never finished absent",
    (status) => {
      const { store, service, council } = setUp(status);

      service.recoverOnStartup();

      const after = service.get(council.id);
      expect(after).toMatchObject({ status: "failed", error: STOPPED });
      expect(after?.seats.map((seat) => [seat.status, seat.absentReason])).toEqual([
        ["done", null],
        ["absent", STOPPED],
        ["absent", STOPPED],
      ]);
      expect(reduceCouncil(store.listEvents(council.id))).toEqual(after);
    },
  );

  it.each(["decided", "failed", "cancelled"] as const)("leaves a %s council alone", (status) => {
    const { store, service, council } = setUp(status);

    service.recoverOnStartup();

    expect(service.get(council.id)).toEqual(council);
    expect(store.listEvents(council.id)).toHaveLength(1);
  });

  it("leaves a council that is running now alone", async () => {
    const { service } = setUp("decided");
    const model = { profileId: "p", model: "m" };
    const running = service.start({ question: "Now?", voices: [{ model }, { model }] });

    service.recoverOnStartup();

    expect(service.get(running.id)?.status).toBe("answering");
    await service.shutdown();
  });
});
