import { ValidationError, type TimerTarget } from "@chorus/core";

import type { Store } from "@/domain/persistence/store.js";
import type { TerminalServicePort } from "@/domain/terminals/terminalPort.js";
import type { Logger } from "@/lib/logger.js";

import { chorusTargetHandle, parseTargetHandle } from "./timerDelivery.js";
import type { TerminalFocusPort, TerminalInfo, TerminalListerPort } from "./timerModel.js";

export interface TimerTargetsDeps {
  store: Pick<Store, "listProjects" | "listThreads" | "listTeamRuns">;
  terminals: Pick<TerminalServicePort, "listOpenTerminals">;
  /** The composite terminal adapter: Orca terminals and other Windows consoles. */
  consoles: TerminalListerPort & TerminalFocusPort;
  logger: Logger;
}

const GOAL_PREVIEW_LENGTH = 80;

/** What a timer can be sent to right now, and bringing an outside terminal to the front. */
export class TimerTargets {
  constructor(private readonly deps: TimerTargetsDeps) {}

  /** A source that fails is skipped (and logged); the others are still listed. */
  async list(): Promise<TimerTarget[]> {
    return [
      ...(await this.collect("threads", () => this.threadTargets())),
      ...(await this.collect("team runs", () => this.teamTargets())),
      ...(await this.collect("terminals", () => this.chorusTerminalTargets())),
      ...(await this.collect("orca and console terminals", () => this.outsideTargets())),
    ];
  }

  /** Only a terminal outside Chorus can be brought to the front by the server. */
  async focus(handle: string): Promise<void> {
    const target = parseTargetHandle(handle);
    if (target.kind !== "orca_terminal" && target.kind !== "console") {
      throw new ValidationError(
        `"${handle}" lives inside Uriel and cannot be brought to the front`,
      );
    }
    await this.deps.consoles.focusTerminal(handle);
  }

  private async collect(
    source: string,
    read: () => TimerTarget[] | Promise<TimerTarget[]>,
  ): Promise<TimerTarget[]> {
    try {
      return await read();
    } catch (error) {
      this.deps.logger.warn("timer targets skipped a source that failed", {
        source,
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  private threadTargets(): TimerTarget[] {
    const projects = this.projectNames();
    return this.deps.store.listThreads({ includeArchived: false }).map((thread) => ({
      handle: chorusTargetHandle("thread", thread.id),
      kind: "thread",
      title: thread.title,
      project: thread.projectId === null ? null : (projects.get(thread.projectId) ?? null),
      detail: thread.worktree?.branch ?? thread.profileId,
      connected: true,
      isCurrent: false,
    }));
  }

  private teamTargets(): TimerTarget[] {
    const projects = this.projectNames();
    return this.deps.store
      .listTeamRuns({ activeOnly: true })
      .filter((run) => run.status === "running")
      .map((run) => ({
        handle: chorusTargetHandle("team", run.id),
        kind: "team",
        title: preview(run.goal),
        project: projects.get(run.projectId) ?? null,
        detail: "team run",
        connected: true,
        isCurrent: false,
      }));
  }

  private chorusTerminalTargets(): TimerTarget[] {
    return this.deps.terminals.listOpenTerminals().map((terminal) => ({
      handle: chorusTargetHandle("chorus_terminal", terminal.id),
      kind: "chorus_terminal",
      title: `Terminal in ${terminal.label}`,
      project: terminal.label,
      detail: null,
      connected: true,
      isCurrent: false,
    }));
  }

  private async outsideTargets(): Promise<TimerTarget[]> {
    const terminals = await this.deps.consoles.listTerminals();
    return terminals.map(toOutsideTarget);
  }

  private projectNames(): Map<string, string> {
    return new Map(this.deps.store.listProjects().map((project) => [project.id, project.name]));
  }
}

function toOutsideTarget(terminal: TerminalInfo): TimerTarget {
  return {
    handle: terminal.handle,
    kind: terminal.source === "universal" ? "console" : "orca_terminal",
    title: terminal.title,
    project: terminal.project ?? null,
    detail: terminal.branch ?? terminal.agentIdentity ?? terminal.preview ?? null,
    connected: terminal.connected !== false,
    isCurrent: terminal.isCurrent === true,
  };
}

function preview(goal: string): string {
  const oneLine = goal.replace(/\s+/g, " ").trim();
  return oneLine.length <= GOAL_PREVIEW_LENGTH
    ? oneLine
    : `${oneLine.slice(0, GOAL_PREVIEW_LENGTH - 3)}...`;
}
