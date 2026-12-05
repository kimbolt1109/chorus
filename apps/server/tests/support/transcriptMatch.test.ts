import { describe, expect, it } from "vitest";

import { matchFrame } from "./transcriptMatch.mjs";

describe("matchFrame exact comparison", () => {
  it("returns null for deeply equal frames", () => {
    const frame = { id: 1, method: "initialize", params: { caps: [1, "two", null, true] } };
    expect(matchFrame(frame, structuredClone(frame))).toBeNull();
  });

  it("ignores key order", () => {
    expect(matchFrame({ a: 1, b: 2 }, { b: 2, a: 1 })).toBeNull();
  });

  it("describes a differing scalar with its path", () => {
    expect(matchFrame({ params: { cwd: "/a" } }, { params: { cwd: "/b" } })).toBe(
      '$.params.cwd: expected "/a", got "/b"',
    );
  });

  it("reports a missing key", () => {
    expect(matchFrame({ id: 1, method: "x" }, { id: 1 })).toBe('$: missing key "method"');
  });

  it("reports an unexpected extra key", () => {
    expect(matchFrame({ id: 1 }, { id: 1, extra: true })).toBe('$: unexpected key "extra"');
  });

  it("compares arrays element by element", () => {
    expect(matchFrame({ list: [1, 2, 3] }, { list: [1, 2, 3] })).toBeNull();
    expect(matchFrame({ list: [1, 2, 3] }, { list: [1, 9, 3] })).toBe(
      "$.list[1]: expected 2, got 9",
    );
  });

  it("reports an array length difference", () => {
    expect(matchFrame([1, 2], [1])).toBe("$: expected 2 array items, got 1");
  });

  it("does not treat an array as an object or the reverse", () => {
    expect(matchFrame({ a: 1 }, [1])).toBe("$: expected an object, got [1]");
    expect(matchFrame([1], { a: 1 })).toBe('$: expected an array, got {"a":1}');
  });

  it("distinguishes null from a missing value and from other types", () => {
    expect(matchFrame({ a: null }, { a: null })).toBeNull();
    expect(matchFrame({ a: null }, { a: 0 })).toBe("$.a: expected null, got 0");
    expect(matchFrame({ a: 1 }, { a: "1" })).toBe('$.a: expected 1, got "1"');
  });

  it("shortens very long values in the description", () => {
    const description = matchFrame("short", "x".repeat(500));
    expect(description).not.toBeNull();
    expect((description ?? "").length).toBeLessThan(140);
    expect(description).toContain("...");
  });
});

describe("matchFrame placeholders", () => {
  it('matches any present value with "<any>"', () => {
    expect(matchFrame({ a: "<any>" }, { a: { deep: [1] } })).toBeNull();
    expect(matchFrame({ a: "<any>" }, { a: null })).toBeNull();
  });

  it('requires the key to exist when the expected value is "<any>"', () => {
    expect(matchFrame({ a: "<any>" }, {})).toBe('$: missing key "a"');
  });

  it('matches strings with "<string>" and rejects other types', () => {
    expect(matchFrame({ a: "<string>" }, { a: "" })).toBeNull();
    expect(matchFrame({ a: "<string>" }, { a: 5 })).toBe("$.a: expected a string, got 5");
  });

  it('matches numbers with "<number>" and rejects numeric strings', () => {
    expect(matchFrame({ a: "<number>" }, { a: -1.5 })).toBeNull();
    expect(matchFrame({ a: "<number>" }, { a: "5" })).toBe('$.a: expected a number, got "5"');
  });

  it('matches uuids with "<uuid>" and rejects other strings', () => {
    expect(matchFrame({ a: "<uuid>" }, { a: "3f2b8c1e-9d4a-4b6f-8e21-0a7c5d9e1f34" })).toBeNull();
    expect(matchFrame({ a: "<uuid>" }, { a: "3F2B8C1E-9D4A-4B6F-8E21-0A7C5D9E1F34" })).toBeNull();
    expect(matchFrame({ a: "<uuid>" }, { a: "not-a-uuid" })).toBe(
      '$.a: expected a uuid, got "not-a-uuid"',
    );
    expect(matchFrame({ a: "<uuid>" }, { a: 7 })).toBe("$.a: expected a uuid, got 7");
  });

  it("applies placeholders inside arrays and nested objects", () => {
    const expected = { items: [{ id: "<uuid>", n: "<number>" }, "<any>"] };
    const actual = {
      items: [{ id: "3f2b8c1e-9d4a-4b6f-8e21-0a7c5d9e1f34", n: 2 }, { whatever: true }],
    };
    expect(matchFrame(expected, actual)).toBeNull();
  });

  it('allows extra keys at the level that declares "<rest>": true', () => {
    expect(matchFrame({ id: 1, "<rest>": true }, { id: 1, extra: "yes", more: [] })).toBeNull();
  });

  it('still requires the declared keys when "<rest>" is present', () => {
    expect(matchFrame({ id: 1, "<rest>": true }, { extra: 1 })).toBe('$: missing key "id"');
  });

  it('applies "<rest>" only to the level that declares it', () => {
    const expected = { outer: { inner: 1 }, "<rest>": true };
    expect(matchFrame(expected, { outer: { inner: 1 }, extra: 1 })).toBeNull();
    expect(matchFrame(expected, { outer: { inner: 1, extra: 1 } })).toBe(
      '$.outer: unexpected key "extra"',
    );
  });

  it('does not let an actual "<rest>" key satisfy anything', () => {
    expect(matchFrame({ a: 1 }, { a: 1, "<rest>": true })).toBe('$: unexpected key "<rest>"');
  });
});
