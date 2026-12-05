import { AppError, ValidationError } from "@chorus/core";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { decodeJson, decodePayload, encodePayload, readNumber, readString } from "./rowCodec.js";

const Box = z.object({ n: z.number() });
const source = { table: "boxes", id: "box-7" };

function messageOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "";
}

describe("readString", () => {
  it("returns a text column", () => {
    expect(readString({ name: "x" }, "name")).toBe("x");
  });

  it("throws an internal error when the column is not text", () => {
    expect(() => readString({ name: 4 }, "name")).toThrow(AppError);
    expect(() => readString({}, "name")).toThrow(/"name"/);
  });
});

describe("readNumber", () => {
  it("returns a numeric column", () => {
    expect(readNumber({ n: 4 }, "n")).toBe(4);
  });

  it("throws an internal error when the column is not a number", () => {
    expect(() => readNumber({ n: "4" }, "n")).toThrow(AppError);
    expect(() => readNumber({ n: null }, "n")).toThrow(/"n"/);
  });
});

describe("encodePayload", () => {
  it("serializes a value to JSON", () => {
    expect(encodePayload({ a: [1, 2] })).toBe('{"a":[1,2]}');
  });

  it("throws a validation error for undefined", () => {
    expect(() => encodePayload(undefined)).toThrow(ValidationError);
  });

  it("throws a validation error for a circular value", () => {
    const loop: Record<string, unknown> = {};
    loop["self"] = loop;
    expect(() => encodePayload(loop)).toThrow(ValidationError);
  });
});

describe("decodePayload", () => {
  it("returns the parsed value when it matches the schema", () => {
    expect(decodePayload(Box, source, '{"n":1}')).toEqual({ n: 1 });
  });

  it("names the table and id when the value fails the schema", () => {
    const message = messageOf(() => decodePayload(Box, source, '{"n":"x"}'));
    expect(message).toContain("boxes");
    expect(message).toContain("box-7");
    expect(message).toContain("n:");
  });

  it("names the table and id when the text is not JSON", () => {
    const message = messageOf(() => decodePayload(Box, source, "{oops"));
    expect(message).toContain("boxes");
    expect(message).toContain("box-7");
    expect(message).toContain("not valid JSON");
  });

  it("raises an internal AppError", () => {
    expect(() => decodePayload(Box, source, "{}")).toThrow(AppError);
  });
});

describe("decodeJson", () => {
  it("returns the parsed value", () => {
    expect(decodeJson(source, '{"a":1}')).toEqual({ a: 1 });
  });

  it("names the table and id when the text is not JSON", () => {
    expect(messageOf(() => decodeJson(source, "{oops"))).toContain("box-7");
  });
});
