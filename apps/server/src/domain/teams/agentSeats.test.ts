import { describe, expect, it } from "vitest";

import { AgentSeats } from "./agentSeats.js";

function setup(places: number) {
  let free = places;
  const left: string[] = [];
  const seats = new AgentSeats({
    count: (_role, _profileId, by) => void (free -= by),
    hasRoom: () => free > 0,
    onLeft: () => left.push("left"),
  });
  const seated: string[] = [];
  const back = (name: string, signal?: AbortSignal) =>
    seats
      .of("workers", "claude")
      .take(signal)
      .then(() => seated.push(name));
  return { seats, seated, left, back, free: () => free, end: () => void (free += 1) };
}

const settle = async () => void (await new Promise((resolve) => setTimeout(resolve, 0)));

describe("AgentSeats", () => {
  it("frees the place of an agent that leaves, and says so", () => {
    const run = setup(0);
    run.seats.of("workers", "claude").leave();
    expect(run.free()).toBe(1);
    expect(run.left).toEqual(["left"]);
  });

  it("seats an agent at once when there is room, and in turn when there is none", async () => {
    const run = setup(1);
    void run.back("first");
    void run.back("second");
    void run.back("third");
    await settle();
    expect(run.seated).toEqual(["first"]);
    expect(run.seats.isAnyoneWaiting).toBe(true);

    run.end();
    run.seats.seatReturning();
    await settle();
    expect(run.seated).toEqual(["first", "second"]);
    expect(run.free()).toBe(0);
  });

  it("lets go of an agent whose run is cancelled, and still counts it until its caller ends", async () => {
    const run = setup(0);
    const controller = new AbortController();
    void run.back("only", controller.signal);
    controller.abort();
    await settle();
    expect(run.seated).toEqual(["only"]);
    expect(run.free()).toBe(-1);
    expect(run.seats.isAnyoneWaiting).toBe(false);
  });
});
