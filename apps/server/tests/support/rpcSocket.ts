import type { RpcMethod, RpcParams, RpcResult, ServerFrame, Topic } from "@chorus/core";
import WebSocket from "ws";

/** A minimal WebSocket client speaking the same JSON frames as apps/web. */
export class RpcSocket {
  /** What came for the topics it subscribed to, in order. */
  readonly streamed: ServerFrame[] = [];
  private readonly socket: WebSocket;
  private readonly pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  private readonly opened: Promise<void>;
  private nextId = 0;

  constructor(url: string) {
    this.socket = new WebSocket(url);
    this.opened = new Promise((resolve, reject) => {
      this.socket.once("open", () => resolve());
      this.socket.once("error", (error) => reject(error));
    });
    this.socket.on("message", (raw) => this.handle(raw.toString()));
  }

  ready(): Promise<void> {
    return this.opened;
  }

  /** Resolves with the result, or rejects with `<code>: <message>` from the server. */
  call<M extends RpcMethod>(method: M, params: RpcParams<M>): Promise<RpcResult<M>> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: (value) => resolve(value as RpcResult<M>), reject });
      this.socket.send(JSON.stringify({ t: "req", id, method, params }));
    });
  }

  subscribe(topic: Topic): void {
    this.socket.send(JSON.stringify({ t: "sub", id: this.nextId++, topic, afterSeq: null }));
  }

  close(): void {
    if (this.socket.readyState === WebSocket.OPEN) this.socket.close();
  }

  private handle(raw: string): void {
    const frame = JSON.parse(raw) as ServerFrame;
    if (frame.t !== "res" && frame.t !== "err") {
      this.streamed.push(frame);
      return;
    }
    const waiter = this.pending.get(frame.id);
    if (waiter === undefined) return;
    this.pending.delete(frame.id);
    if (frame.t === "err") waiter.reject(new Error(`${frame.error.code}: ${frame.error.message}`));
    else waiter.resolve(frame.result);
  }
}
