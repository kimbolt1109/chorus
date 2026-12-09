import type { StreamKey } from "@/domain/persistence/store.js";
import { ShellNotificationService } from "@/domain/notifications/shellNotificationService.js";
import type { StreamFrame, StreamSink } from "@/domain/streams/streamHub.js";
import type { Logger } from "@/lib/logger.js";

import type { ShellOutbound } from "./shellStdio.js";

const SHELL_STREAM: StreamKey = "shell";
/** Wait this long before reopening a shell stream that ended. */
const REOPEN_DELAY_MS = 1_000;

export interface ShellNotificationLinkOptions {
  /** The server's own stream hub: the same feed the web page's "shell" topic reads. */
  hub: { subscribe(stream: StreamKey, afterSeq: number | null, sink: StreamSink): () => void };
  /** Where `chorus.notify` and `chorus.busy` go: the shell's end of the standard streams. */
  shell: { send(message: ShellOutbound): void };
  isWindowFocused(): boolean;
  notificationsEnabled(): boolean;
  logger: Logger;
}

export interface ShellNotificationLink {
  /** Stops listening and sending. The shell's streams stay open. */
  close(): void;
}

/**
 * Tells the desktop shell when to show a notification and how many agents are working, from the
 * events the server publishes to its own "shell" stream. A stream that ends is opened again, from
 * a fresh snapshot, so what happened in between is not announced.
 */
export function connectShellNotifications(
  options: ShellNotificationLinkOptions,
): ShellNotificationLink {
  const { hub, shell, logger } = options;
  const service = new ShellNotificationService({
    isWindowFocused: options.isWindowFocused,
    notificationsEnabled: options.notificationsEnabled,
    notify: (notification) => shell.send({ type: "chorus.notify", ...notification }),
    busy: (working) => shell.send({ type: "chorus.busy", working }),
  });
  let closed = false;
  let unsubscribe: () => void = () => {};
  let reopenTimer: ReturnType<typeof setTimeout> | null = null;

  const sink: StreamSink = {
    send(frame: StreamFrame): void {
      if (closed) return;
      if (frame.kind === "end") {
        logger.warn("the shell stream ended; opening it again", { reason: frame.reason });
        scheduleReopen();
        return;
      }
      try {
        service.handleFrame(frame);
      } catch (error) {
        // A throw would make the hub drop this subscription, and the shell would hear nothing more.
        logger.warn("could not tell the desktop shell", { error });
      }
    },
  };

  function open(): void {
    if (closed) return;
    unsubscribe = hub.subscribe(SHELL_STREAM, null, sink);
  }

  function scheduleReopen(): void {
    if (closed || reopenTimer !== null) return;
    unsubscribe();
    unsubscribe = () => {};
    reopenTimer = setTimeout(() => {
      reopenTimer = null;
      open();
    }, REOPEN_DELAY_MS);
    reopenTimer.unref();
  }

  open();

  return {
    close(): void {
      closed = true;
      if (reopenTimer !== null) clearTimeout(reopenTimer);
      reopenTimer = null;
      unsubscribe();
      unsubscribe = () => {};
    },
  };
}
