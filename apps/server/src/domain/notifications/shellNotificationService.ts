import {
  AutomationEventSchema,
  AutomationSnapshotSchema,
  ShellEventSchema,
  ShellSnapshotSchema,
} from "@chorus/core";

import type { StreamFrame } from "@/domain/streams/streamHub.js";

import {
  buildNotificationForAutomationEvent,
  createAutomationLedger,
  seedAutomationLedger,
} from "./automationNotifications.js";
import {
  buildNotificationForShellEvent,
  countWorkingAgents,
  createStatusLedger,
  seedStatusLedger,
  type ShellNotification,
} from "./shellNotifications.js";

/** How many notification ids are remembered to catch the same event arriving twice. */
const REMEMBERED_NOTIFICATIONS = 256;

export interface ShellNotificationPorts {
  /** The owner's "Notifications" preference, read when a notification would be shown. */
  notificationsEnabled(): boolean;
  /** Whether the desktop window has focus right now. */
  isWindowFocused(): boolean;
  notify(notification: ShellNotification): void;
  /** Called with the number of working agents on the first reading and whenever it changes. */
  busy(working: number): void;
}

/**
 * Decides, from the shell and automation streams, what the desktop shell should show and say. It holds the rules
 * the former Electron shell used: nothing while the window has focus, nothing
 * while the owner has notifications off, and nothing for what was already true when the stream
 * opened. The shell only displays what this tells it.
 */
export class ShellNotificationService {
  private ledger = createStatusLedger();
  private readonly automation = createAutomationLedger();
  private readonly seen = new Set<string>();
  private lastBusy: number | null = null;

  constructor(private readonly ports: ShellNotificationPorts) {}

  /** Feeds one frame of the "shell" stream. Frames it does not use are ignored. */
  handleFrame(frame: StreamFrame): void {
    if (frame.kind === "snapshot") {
      const snapshot = ShellSnapshotSchema.safeParse(frame.data);
      if (!snapshot.success) return;
      this.ledger = createStatusLedger();
      seedStatusLedger(this.ledger, snapshot.data);
    } else if (frame.kind === "event") {
      const event = ShellEventSchema.safeParse(frame.event);
      if (!event.success) return;
      const notification = buildNotificationForShellEvent(event.data, frame.seq, this.ledger);
      if (notification !== null) this.deliver(notification);
    } else {
      return;
    }
    this.reportBusy();
  }

  /** Feeds one frame of the "automation" stream. Frames it does not use are ignored. */
  handleAutomationFrame(frame: StreamFrame): void {
    if (frame.kind === "snapshot") {
      const snapshot = AutomationSnapshotSchema.safeParse(frame.data);
      if (snapshot.success) seedAutomationLedger(this.automation, snapshot.data);
    } else if (frame.kind === "event") {
      const event = AutomationEventSchema.safeParse(frame.event);
      if (!event.success) return;
      const notification = buildNotificationForAutomationEvent(event.data, this.automation);
      if (notification !== null) this.deliver(notification);
    }
  }

  private deliver(notification: ShellNotification): void {
    if (this.seen.has(notification.id)) return;
    this.seen.add(notification.id);
    if (this.seen.size > REMEMBERED_NOTIFICATIONS) {
      const oldest = this.seen.values().next();
      if (!oldest.done) this.seen.delete(oldest.value);
    }
    if (this.ports.isWindowFocused() || !this.ports.notificationsEnabled()) return;
    this.ports.notify(notification);
  }

  private reportBusy(): void {
    const working = countWorkingAgents(this.ledger);
    if (working === this.lastBusy) return;
    this.lastBusy = working;
    this.ports.busy(working);
  }
}
