import type { AdapterEvent } from "@chorus/core";
import { expect, it } from "vitest";

import { LifeSigns } from "./lifeSigns.js";

it("passes on at most one sign of life every ten seconds", () => {
  const events: AdapterEvent[] = [];
  let seconds = 0;
  const signs = new LifeSigns(
    (event) => events.push(event),
    () => new Date(Date.UTC(2026, 11, 26, 0, 0, seconds)).toISOString(),
  );

  for (seconds = 0; seconds < 25; seconds += 1) signs.note();

  expect(events).toEqual([{ type: "alive" }, { type: "alive" }, { type: "alive" }]);
});
