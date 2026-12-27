import type { IncomingHttpHeaders, IncomingMessage } from "node:http";

import { describe, expect, it } from "vitest";

import { tokenSource } from "./httpCodec.js";

function request(remoteAddress: string | undefined, headers: IncomingHttpHeaders = {}) {
  return { socket: { remoteAddress }, headers } as IncomingMessage;
}

describe("tokenSource", () => {
  it.each(["127.0.0.1", "127.9.9.9", "::1", "::ffff:127.0.0.1"])(
    "takes %s for this computer",
    (address) => {
      expect(tokenSource(request(address))).toBe("this-computer");
    },
  );

  it.each(["192.168.1.20", "100.64.0.7", "::ffff:192.168.1.20", "fe80::1", undefined])(
    "takes %s for the network",
    (address) => {
      expect(tokenSource(request(address))).toBe("network");
    },
  );

  it("does not trust a proxy on this computer, which hands on requests from anywhere", () => {
    expect(tokenSource(request("127.0.0.1", { "x-forwarded-for": "203.0.113.9" }))).toBe("network");
    expect(tokenSource(request("::1", { forwarded: "for=203.0.113.9" }))).toBe("network");
  });
});
