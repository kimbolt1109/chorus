import { ClientFrameSchema, type ClientFrame } from "@chorus/core";

import type { WebSocketLike } from "./createRpcClient";

type ReceiveFrame = (frame: ClientFrame, socket: MemorySocket) => void;

export class MemorySocket implements WebSocketLike {
  onopen: WebSocketLike["onopen"] = null;
  onmessage: WebSocketLike["onmessage"] = null;
  onclose: WebSocketLike["onclose"] = null;
  private state: "connecting" | "open" | "closed" = "connecting";

  constructor(
    readonly url: string,
    private readonly receiveFrame: ReceiveFrame,
  ) {}

  open() {
    if (this.state !== "connecting") return;
    this.state = "open";
    this.onopen?.(new Event("open"));
  }

  send(text: string) {
    if (this.state !== "open") throw new Error("Memory socket is not open");
    this.receiveFrame(ClientFrameSchema.parse(JSON.parse(text)), this);
  }

  receive(frame: unknown) {
    this.receiveText(JSON.stringify(frame));
  }

  receiveText(data: string) {
    if (this.state === "open") this.onmessage?.(new MessageEvent("message", { data }));
  }

  close(code = 1000) {
    if (this.state === "closed") return;
    this.state = "closed";
    this.onclose?.(new CloseEvent("close", { code }));
  }
}

export function createMemoryTransport(receiveFrame: ReceiveFrame, autoOpen = true) {
  return (url: string): MemorySocket => {
    const socket = new MemorySocket(url, receiveFrame);
    if (autoOpen) queueMicrotask(() => socket.open());
    return socket;
  };
}
