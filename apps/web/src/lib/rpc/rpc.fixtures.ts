import type { ClientFrame } from "@chorus/core";

import { createRpcClient } from "./createRpcClient";
import { createMemoryTransport, type MemorySocket } from "./memoryTransport";

export function rpcFixture(random = () => 0.5) {
  const sockets: MemorySocket[] = [];
  const frames: ClientFrame[] = [];
  const transport = createMemoryTransport((frame) => frames.push(frame), false);
  const client = createRpcClient({
    url: "https://example.test/",
    token: "a + b",
    random,
    createSocket(url) {
      const socket = transport(url);
      sockets.push(socket);
      return socket;
    },
    timers: {
      setTimeout: (callback, ms) => setTimeout(callback, ms),
      clearTimeout: (timeout) => clearTimeout(timeout),
    },
  });
  const socket = () => {
    const current = sockets.at(-1);
    if (current === undefined) throw new Error("No socket has been created");
    return current;
  };
  const frame = <T extends ClientFrame["t"]>(type: T): Extract<ClientFrame, { t: T }> => {
    const last = frames.findLast((entry) => entry.t === type);
    if (last === undefined) throw new Error("No " + type + " frame has been sent");
    return last as Extract<ClientFrame, { t: T }>;
  };
  return { client, sockets, frames, socket, frame };
}
