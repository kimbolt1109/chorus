import { describe, expect, it } from "vitest";

import { parseTerminalInvitation } from "./terminalInvitation.js";

describe("parseTerminalInvitation", () => {
  const invitation = { port: 50123, pid: 4242, key: "k".repeat(43) };

  it("reads what the server wrote", () => {
    expect(parseTerminalInvitation(JSON.stringify(invitation))).toEqual(invitation);
  });

  it.each([
    ["an empty file, before the key is in it", ""],
    ["half a file", '{"port":50123,"pid"'],
    ["a port that cannot be one", JSON.stringify({ ...invitation, port: 70_000 })],
    ["no key", JSON.stringify({ port: 50123, pid: 4242 })],
    ["another kind of file", "[]"],
  ])("takes %s for no invitation", (_name, text) => {
    expect(parseTerminalInvitation(text)).toBeNull();
  });
});
