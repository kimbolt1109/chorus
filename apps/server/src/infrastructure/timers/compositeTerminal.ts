import type {
  CurrentShellPort,
  MessageDispatcherPort,
  TerminalFocusPort,
  TerminalInfo,
  TerminalListerPort,
} from "@/domain/timers/timerModel.js";
import {
  UNIVERSAL_HANDLE_PREFIX,
  parseUniversalHandle,
} from "@/infrastructure/timers/universalTerminal.js";
import { ProviderError, ValidationError } from "@chorus/core";

export interface CompositeTerminalOptions {
  /** Reports one source failing while the other still answers. */
  readonly onError?: (source: "orca" | "universal", error: unknown) => void;
  /** Reports when a source succeeds (useful for clearing prior error state). */
  readonly onRecover?: (source: "orca" | "universal") => void;
}

type TerminalSourceAdapter = TerminalListerPort &
  MessageDispatcherPort &
  Partial<TerminalFocusPort> &
  Partial<CurrentShellPort>;

/**
 * Presents Orca terminals and universal (non-Orca) terminals as one list.
 *
 * Delivery and focus are routed by handle: `universal:<pid>` goes to the
 * Windows console helper, everything else to the Orca CLI. A missing Orca app
 * no longer hides the terminals that are still running outside Orca.
 */
export class CompositeTerminalAdapter
  implements TerminalListerPort, MessageDispatcherPort, TerminalFocusPort, CurrentShellPort
{
  constructor(
    private readonly orca: TerminalSourceAdapter,
    private readonly universal: TerminalSourceAdapter,
    private readonly options: CompositeTerminalOptions = {},
  ) {}

  setCurrentShellPid(pid: number | undefined): void {
    this.universal.setCurrentShellPid?.(pid);
  }

  async listTerminals(): Promise<readonly TerminalInfo[]> {
    const [orcaResult, universalResult] = await Promise.allSettled([
      this.orca.listTerminals(),
      this.universal.listTerminals(),
    ]);

    if (orcaResult.status === "rejected") {
      this.options.onError?.("orca", orcaResult.reason);
    } else {
      this.options.onRecover?.("orca");
    }
    if (universalResult.status === "rejected") {
      this.options.onError?.("universal", universalResult.reason);
    } else {
      this.options.onRecover?.("universal");
    }

    if (orcaResult.status === "rejected" && universalResult.status === "rejected") {
      const orcaMsg =
        orcaResult.reason instanceof Error ? orcaResult.reason.message : String(orcaResult.reason);
      const univMsg =
        universalResult.reason instanceof Error
          ? universalResult.reason.message
          : String(universalResult.reason);
      throw new ProviderError({
        class: "provider_error",
        message: `All terminal sources unavailable — Orca: ${orcaMsg}; Universal: ${univMsg}`,
        retryable: false,
      });
    }

    const universalTerminals = universalResult.status === "fulfilled" ? universalResult.value : [];
    const universalCurrent = universalTerminals.some((terminal) => terminal.isCurrent === true);
    const orcaTerminals = (orcaResult.status === "fulfilled" ? orcaResult.value : []).map(
      (terminal) =>
        universalCurrent && terminal.isCurrent === true
          ? { ...terminal, isCurrent: false }
          : terminal,
    );

    return [...orcaTerminals, ...universalTerminals];
  }

  async sendMessage(handle: string, message: string): Promise<void> {
    if (handle.startsWith(UNIVERSAL_HANDLE_PREFIX)) {
      if (parseUniversalHandle(handle) === undefined) {
        throw new ValidationError(`invalid universal terminal handle "${handle}"`);
      }
      return this.universal.sendMessage(handle, message);
    }
    return this.orca.sendMessage(handle, message);
  }

  async focusTerminal(handle: string): Promise<void> {
    if (handle.startsWith(UNIVERSAL_HANDLE_PREFIX)) {
      if (parseUniversalHandle(handle) === undefined) {
        throw new ValidationError(`invalid universal terminal handle "${handle}"`);
      }
      if (!this.universal.focusTerminal) {
        throw new ValidationError("focusing universal terminals is not supported");
      }
      return this.universal.focusTerminal(handle);
    }
    if (!this.orca.focusTerminal) {
      throw new ValidationError("focusing Orca terminals is not supported");
    }
    return this.orca.focusTerminal(handle);
  }
}
