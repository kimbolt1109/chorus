import { describe, expect, it } from "vitest";

import { wellFormed } from "./wellFormed.js";

describe("text without half characters", () => {
  it("shows a sign where only one half of an emoji is left", () => {
    expect(wellFormed("go \ud83d")).toBe("go \ufffd");
    expect(wellFormed("\ude80 go")).toBe("\ufffd go");
    expect(wellFormed("\ude80\ud83d")).toBe("\ufffd\ufffd");
  });

  it("leaves whole characters alone", () => {
    expect(wellFormed("ünï 🚀🚀 \u0000\r\n")).toBe("ünï 🚀🚀 \u0000\r\n");
  });
});
