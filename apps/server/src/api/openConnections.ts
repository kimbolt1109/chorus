import type { Server } from "node:http";
import type { Socket } from "node:net";

/** How long a request in flight may still take once its server closes. */
export const CLOSE_GRACE_MS = 2_000;

export interface OpenConnections {
  /** Stops listening at once, and ends what is still open after `graceMs`. */
  close(graceMs: number): Promise<void>;
}

/**
 * Follows the connections of `server`, so that closing it always comes to an end. Node waits for
 * every request in flight, for as long as the other side likes, and `closeAllConnections()` does not
 * know a socket that has asked for an upgrade.
 */
export function followConnections(server: Server): OpenConnections {
  /** Every open socket, and how many requests keep it: until the answer is out, or for an upgrade. */
  const open = new Map<Socket, number>();
  let isClosing = false;

  const endUnused = (socket: Socket): void => {
    if (isClosing && open.get(socket) === 0) socket.destroySoon();
  };
  const keep = (socket: Socket, change: 1 | -1): void => {
    const requests = open.get(socket);
    if (requests === undefined) return;
    open.set(socket, requests + change);
    endUnused(socket);
  };
  server.on("connection", (socket: Socket) => {
    open.set(socket, 0);
    socket.once("close", () => open.delete(socket));
  });
  server.on("request", ({ socket }, res) => {
    if (!open.has(socket)) return;
    keep(socket, 1);
    res.once("close", () => keep(socket, -1));
  });
  server.on("upgrade", ({ socket }) => keep(socket, 1));

  return {
    close(graceMs) {
      if (!server.listening) return Promise.resolve();
      isClosing = true;
      // `close()` calls this. Node's own also cuts an answer that has ended and is still being sent.
      server.closeIdleConnections = () => {
        for (const socket of open.keys()) endUnused(socket);
      };
      return new Promise((resolve, reject) => {
        const grace = setTimeout(() => {
          for (const socket of open.keys()) socket.destroy();
        }, graceMs);
        server.close((error) => {
          clearTimeout(grace);
          if (error === undefined) resolve();
          else reject(error);
        });
      });
    },
  };
}
