import { describe, expect, it } from "vitest";

import { TextTail } from "./textTail.js";

describe("TextTail", () => {
  it("reads back everything while it fits", () => {
    const tail = new TextTail(10);
    tail.append("ab");
    tail.append("cd");
    expect(tail.toString()).toBe("abcd");
  });

  it("keeps the newest characters when chunks push past the limit", () => {
    const tail = new TextTail(8);
    for (const chunk of ["abc", "def", "ghij"]) tail.append(chunk);
    expect(tail.toString()).toBe("cdefghij");
  });

  it("keeps the end of a chunk that is longer than the limit", () => {
    const tail = new TextTail(4);
    tail.append("ab");
    tail.append("cdefghij");
    expect(tail.toString()).toBe("ghij");
  });

  it("starts again on replace", () => {
    const tail = new TextTail(10);
    tail.append("old");
    tail.replace("new output that is long");
    expect(tail.toString()).toBe(" that is long".slice(-10));
    tail.append("!");
    expect(tail.toString()).toBe("that is long!".slice(-10));
  });

  it("matches a plain string tail over many appends of mixed sizes", () => {
    const limit = 20_000;
    const tail = new TextTail(limit);
    let plain = "";
    let seed = 7;
    for (let step = 0; step < 3_000; step += 1) {
      seed = (seed * 48_271) % 2_147_483_647;
      const size = seed % 50 === 0 ? 30_000 : seed % 97;
      const chunk = String.fromCharCode(97 + (step % 26)).repeat(size);
      tail.append(chunk);
      plain = (plain + chunk).slice(-limit);
      if (step % 250 === 0) expect(tail.toString()).toBe(plain);
    }
    expect(tail.toString()).toBe(plain);
  });
});
