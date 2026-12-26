import type { StreamKey } from "@/domain/persistence/store.js";
import { ShellNotificationService } from "@/domain/notifications/shellNotificationService.js";
import type { StreamFrame, StreamSink } from "@/domain/streams/streamHub.js";
import type { Logger } from "@/lib/logger.js";

import type { ShellOutbound } from "./shellStdio.js";

/** Wait this long before reopening a stream that ended, and twice as long after each failure. */
const REOPEN_DELAY_MS = 1_000;
const REOPEN_DELAY_MAX_MS = 60_000;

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
 * events the server publishes to its own "shell" and "automation" streams. A stream that ends is
 * opened again, from a fresh snapshot, so what happened in between is not announced.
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
  const closers = [
    keepOpen(hub, "shell", logger, (frame) => service.handleFrame(frame)),
    keepOpen(hub, "automation", logger, (frame) => service.handleAutomationFrame(frame)),
  ];
  return {
    close(): void {
      for (const close of closers) close();
    },
  };
}

/** Hands every frame of one stream to `handle` and reopens the stream when it ends. */
function keepOpen(
  hub: ShellNotificationLinkOptions["hub"],
  stream: StreamKey,
  logger: Logger,
  handle: (frame: StreamFrame) => void,
): () => void {
  let closed = false;
  let unsubscribe: () => void = () => {};
  let reopenTimer: ReturnType<typeof setTimeout> | null = null;
  let delayMs = REOPEN_DELAY_MS;

  const sink: StreamSink = {
    send(frame: StreamFrame): void {
      if (closed) return;
      if (frame.kind === "end") {
        scheduleReopen(frame.reason);
        return;
      }
      if (frame.kind === "snapshot") delayMs = REOPEN_DELAY_MS;
      try {
        handle(frame);
      } catch (error) {
        // A throw would make the hub drop this subscription, and the shell would hear nothing more.
        logger.warn("could not tell the desktop shell", { stream, error });
      }
    },
  };

  function open(): void {
    if (closed) return;
    unsubscribe = hub.subscribe(stream, null, sink);
  }

  function scheduleReopen(reason: string): void {
    if (closed || reopenTimer !== null) return;
    logger.warn("a stream for the desktop shell ended; opening it again", { stream, reason });
    unsubscribe();
    unsubscribe = () => {};
    reopenTimer = setTimeout(() => {
      reopenTimer = null;
      open();
    }, delayMs);
    reopenTimer.unref();
    delayMs = Math.min(delayMs * 2, REOPEN_DELAY_MAX_MS);
  }

  open();

  return () => {
    closed = true;
    if (reopenTimer !== null) clearTimeout(reopenTimer);
    reopenTimer = null;
    unsubscribe();
    unsubscribe = () => {};
  };
}
