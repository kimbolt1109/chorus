import { TurnItemSchema } from "@chorus/core";
import { expect, it } from "vitest";

import { compactionNotice } from "./compactionNotice.js";

it("is a finished notice in plain words", () => {
  const notice = compactionNotice("n1");

  expect(TurnItemSchema.parse(notice)).toEqual({
    id: "n1",
    type: "notice",
    status: "completed",
    level: "info",
    text: "The conversation was shortened by the CLI.",
  });
});
