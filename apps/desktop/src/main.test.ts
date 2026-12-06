import { describe, expect, it } from "vitest";

import { DESKTOP_APP_NAME } from "./main.js";

describe("desktop scaffold", () => {
  it("exports the app name", () => {
    expect(DESKTOP_APP_NAME).toBe("Chorus");
  });
});
