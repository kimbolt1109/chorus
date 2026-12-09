import { describe, expect, it } from "vitest";
import type {
  MessageDispatcherPort,
  TerminalInfo,
  TerminalListerPort,
} from "@/domain/timers/timerModel.js";
import { ValidationError } from "@chorus/core";
import { CompositeTerminalAdapter } from "./compositeTerminal.js";

class FakeAdapter implements TerminalListerPort, MessageDispatcherPort {
  readonly sent: Array<{ handle: string; message: string }> = [];
  readonly focused: string[] = [];
  currentPid: number | undefined;

  constructor(
    public terminals: TerminalInfo[] = [],
    private readonly failure?: Error,
  ) {}

  async listTerminals(): Promise<readonly TerminalInfo[]> {
    if (this.failure) throw this.failure;
    return this.terminals;
  }

  async sendMessage(handle: string, message: string): Promise<void> {
    this.sent.push({ handle, message });
  }

  async focusTerminal(handle: string): Promise<void> {
    this.focused.push(handle);
  }

  setCurrentShellPid(pid: number | undefined): void {
    this.currentPid = pid;
  }
}

describe("CompositeTerminalAdapter", () => {
  it("merges orca and universal terminals", async () => {
    const orca = new FakeAdapter([
      { handle: "term_a", title: "Orca", isCurrent: true, source: "orca" },
    ]);
    const universal = new FakeAdapter([
      { handle: "universal:10", title: "WT", isCurrent: false, source: "universal" },
    ]);
    const adapter = new CompositeTerminalAdapter(orca, universal);

    const terminals = await adapter.listTerminals();

    expect(terminals.map((terminal) => terminal.handle)).toEqual(["term_a", "universal:10"]);
  });

  it("prefers the universal terminal that launched the timer over Orca's front pane", async () => {
    const orca = new FakeAdapter([
      { handle: "term_a", title: "Orca", isCurrent: true, source: "orca" },
    ]);
    const universal = new FakeAdapter([
      { handle: "universal:10", title: "WT", isCurrent: true, source: "universal" },
    ]);
    const adapter = new CompositeTerminalAdapter(orca, universal);

    const terminals = await adapter.listTerminals();

    expect(terminals.find((terminal) => terminal.handle === "term_a")?.isCurrent).toBe(false);
    expect(terminals.find((terminal) => terminal.handle === "universal:10")?.isCurrent).toBe(true);
  });

  it("keeps working when one source fails and notifies recovery when it comes back", async () => {
    const errors: string[] = [];
    const recovered: string[] = [];
    const orca = new FakeAdapter([], new Error("orca offline"));
    const universal = new FakeAdapter([
      { handle: "universal:10", title: "WT", source: "universal" },
    ]);
    const adapter = new CompositeTerminalAdapter(orca, universal, {
      onError: (source) => errors.push(source),
      onRecover: (source) => recovered.push(source),
    });

    const terminals = await adapter.listTerminals();

    expect(terminals).toHaveLength(1);
    expect(errors).toEqual(["orca"]);
    expect(recovered).toEqual(["universal"]);
  });

  it("fails only when both sources fail and includes both error details", async () => {
    const adapter = new CompositeTerminalAdapter(
      new FakeAdapter([], new Error("orca offline")),
      new FakeAdapter([], new Error("helper missing")),
    );

    await expect(adapter.listTerminals()).rejects.toThrow(/orca offline.*helper missing/);
  });

  it("routes handles by prefix", async () => {
    const orca = new FakeAdapter();
    const universal = new FakeAdapter();
    const adapter = new CompositeTerminalAdapter(orca, universal);

    await adapter.sendMessage("term_a", "hello orca");
    await adapter.sendMessage("universal:42", "hello universal");

    expect(orca.sent).toEqual([{ handle: "term_a", message: "hello orca" }]);
    expect(universal.sent).toEqual([{ handle: "universal:42", message: "hello universal" }]);
  });

  it("rejects a malformed universal handle without falling through to Orca", async () => {
    const orca = new FakeAdapter();
    const universal = new FakeAdapter();
    const adapter = new CompositeTerminalAdapter(orca, universal);

    await expect(adapter.sendMessage("universal:abc", "hello")).rejects.toBeInstanceOf(
      ValidationError,
    );
    expect(orca.sent).toHaveLength(0);
    expect(universal.sent).toHaveLength(0);
  });

  it("routes focusTerminal by prefix and propagates currentShellPid to universal", async () => {
    const orca = new FakeAdapter();
    const universal = new FakeAdapter();
    const adapter = new CompositeTerminalAdapter(orca, universal);

    adapter.setCurrentShellPid(7384);
    expect(universal.currentPid).toBe(7384);

    await adapter.focusTerminal("term_a");
    await adapter.focusTerminal("universal:7384");
    expect(orca.focused).toEqual(["term_a"]);
    expect(universal.focused).toEqual(["universal:7384"]);
  });
});
