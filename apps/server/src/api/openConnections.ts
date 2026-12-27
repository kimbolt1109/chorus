import type { Server } from "node:http";
import type { Socket } from "node:net";

/** How long a request in flight may still take once its server closes. */
export const CLOSE_GRACE_MS = 2_000;

/** How often a closing server looks for connections whose last answer is out. */
const IDLE_SWEEP_MS = 50;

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
  const open = new Set<Socket>();
  server.on("connection", (socket: Socket) => {
    open.add(socket);
    socket.once("close", () => open.delete(socket));
  });

  return {
    close(graceMs) {
      if (!server.listening) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const sweep = setInterval(() => server.closeIdleConnections(), IDLE_SWEEP_MS);
        const grace = setTimeout(() => {
          for (const socket of open) socket.destroy();
        }, graceMs);
        server.close((error) => {
          clearInterval(sweep);
          clearTimeout(grace);
          if (error === undefined) resolve();
          else reject(error);
        });
      });
    },
  };
}
