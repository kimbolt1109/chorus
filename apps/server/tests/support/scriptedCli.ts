import {
  ConflictError,
  type AdapterEvent,
  type ProviderCapabilities,
  type ProviderSession,
} from "@chorus/core";

import { AsyncQueue } from "@/lib/asyncQueue.js";

export const SCRIPTED_CLI_CAPABILITIES: ProviderCapabilities = {
  permissionModes: ["plan", "ask", "full"],
  supportsInterrupt: true,
  supportsResume: true,
  supportsFork: false,
  supportsSteer: false,
  supportsModelSwitch: true,
  supportsModeSwitch: true,
  supportsApprovals: true,
  supportsQuestions: false,
  supportsSystemPromptAppend: true,
  supportsMcpInjection: false,
  supportsImages: false,
  streamsCommandOutput: true,
  hasBackgroundWork: true,
  reportsQuota: false,
};

/** A CLI the test speaks for: it says only what the test emits. */
export class ScriptedCli {
  readonly events = new AsyncQueue<AdapterEvent>();
  readonly sent: string[] = [];
  interrupts = 0;
  closes = 0;
  opens = 0;
  private busy = false;

  emit(...events: AdapterEvent[]): void {
    for (const event of events) {
      if (event.type === "turn.started") this.busy = true;
      if (event.type === "turn.terminal") this.busy = false;
      this.events.push(event);
    }
  }

  session(): ProviderSession {
    this.opens += 1;
    return {
      capabilities: SCRIPTED_CLI_CAPABILITIES,
      events: this.events,
      nativeSessionId: () => "native-1",
      startTurn: async (input) => {
        if (this.busy) throw new ConflictError("A turn is already running");
        this.sent.push(input.text);
        this.emit({ type: "turn.started" });
      },
      steer: async () => undefined,
      interrupt: async () => {
        this.interrupts += 1;
        this.emit({ type: "turn.terminal", status: "interrupted", sessionReusable: true });
      },
      respond: async () => undefined,
      setModel: async () => undefined,
      setMode: async () => undefined,
      close: async () => {
        this.closes += 1;
        this.events.end();
      },
    };
  }
}
