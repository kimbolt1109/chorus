import { describe, expect, it } from "vitest";

import { parseWireLine, textPreview, wireObject, wireObjects, wireString } from "./claudeWire.js";

describe("Claude wire fields", () => {
  it("accepts JSON objects and ignores malformed lines and incompatible fields", () => {
    expect(parseWireLine('{"text":"hello\u2028world"}')).toEqual({ text: "hello\u2028world" });
    expect(parseWireLine("{not JSON")).toBeUndefined();
    expect(parseWireLine("[]")).toBeUndefined();
    expect(wireObject(null)).toBeUndefined();
    expect(wireObjects([null, [], { ok: true }, "sample"])).toEqual([{ ok: true }]);
    expect(wireString("")).toBeUndefined();
  });

  it("preserves tool input text and structured values in previews", () => {
    const code = "interface Login { password: string; }";
    expect(textPreview(code)).toBe(code);
    expect(textPreview({ password: "value", code })).toBe(
      JSON.stringify({ password: "value", code }),
    );
  });
});
