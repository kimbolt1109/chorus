import type { RpcMethod, RpcParams, RpcResult, ServerFrame } from "@chorus/core";
import WebSocket from "ws";

/** One real client connection speaking the same JSON frames as apps/web. */
export class PanelTestClient {
  private readonly socket: WebSocket;
  private readonly pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  private nextId = 0;
  private readonly opened: Promise<void>;

  constructor(url: string, token: string) {
    this.socket = new WebSocket(`${url}?token=${encodeURIComponent(token)}`);
    this.opened = new Promise((resolve, reject) => {
      this.socket.once("open", () => resolve());
      this.socket.once("error", reject);
    });
    this.socket.on("message", (raw) => {
      const frame = JSON.parse(String(raw)) as ServerFrame;
      if (frame.t !== "res" && frame.t !== "err") return;
      const waiter = this.pending.get(frame.id);
      if (waiter === undefined) return;
      this.pending.delete(frame.id);
      if (frame.t === "res") waiter.resolve(frame.result);
      else waiter.reject(new Error(`${frame.error.code}: ${frame.error.message}`));
    });
  }

  async ready(): Promise<void> {
    await this.opened;
  }

  call<M extends RpcMethod>(method: M, params: RpcParams<M>): Promise<RpcResult<M>> {
    const id = this.nextId++;
    return new Promise<RpcResult<M>>((resolve, reject) => {
      this.pending.set(id, {
        resolve: (value) => resolve(value as RpcResult<M>),
        reject,
      });
      this.socket.send(JSON.stringify({ t: "req", id, method, params }));
    });
  }

  close(): void {
    this.socket.close();
  }
}
