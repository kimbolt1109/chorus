import { ProviderError, type ModelSelection } from "@chorus/core";
import { z } from "zod";

import {
  mergeConfigOptions,
  nextConfigCall,
  validateSelection,
  withCurrent,
  type ConfigSlot,
  type DesiredSelection,
  type EffortPolicy,
  type SessionConfig,
} from "@/infrastructure/providers/acp/acpConfig.js";
import type { ModeMapping } from "@/infrastructure/providers/acp/acpFlavor.js";
import { ConfigOptionsResultSchema } from "@/infrastructure/providers/acp/acpMessages.js";
import type { Logger } from "@/lib/logger.js";

export type ConfigCaller = (method: string, params: unknown) => Promise<unknown>;

const ModeUpdateSchema = z.looseObject({ currentModeId: z.string() });

/**
 * The model, effort and mode a session should run, and what the agent last reported. A change is
 * validated before it is stored; if the agent then refuses it, the selection returns to the last
 * one the agent accepted, so one bad request never poisons the turns after it.
 */
export class SelectionKeeper {
  private applied: DesiredSelection;
  private appliedMapping: ModeMapping;
  private generation = 0;
  private applying = false;
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private current: SessionConfig,
    private desired: DesiredSelection,
    private mapping: ModeMapping,
    private dirty: boolean,
    private readonly confirm = false,
    private readonly effortPolicy: EffortPolicy = "fallback",
  ) {
    this.applied = desired;
    this.appliedMapping = mapping;
  }

  get config(): SessionConfig {
    return this.current;
  }

  get level(): string | null {
    return this.mapping.level;
  }

  /** Throws ValidationError, leaving the selection as it was, when the agent does not offer `model`. */
  selectModel(model: ModelSelection): void {
    const next = { ...this.desired, model };
    validateSelection(this.current, next);
    this.desired = next;
    this.commit();
  }

  /** Throws ValidationError, leaving the selection as it was, when the agent offers none of the modes. */
  selectMode(mapping: ModeMapping): void {
    const next = { ...this.desired, sessionModes: mapping.sessionModes };
    validateSelection(this.current, next);
    this.desired = next;
    this.mapping = mapping;
    this.commit();
  }

  /**
   * Sends the calls that bring the agent in line with the selection; a no-op when nothing changed.
   * Calls queue up, and a selection made while one is in flight is applied before it resolves.
   */
  apply(call: ConfigCaller, sessionId: string, log: Logger): Promise<void> {
    const run = this.queue.then(() => this.drain(call, sessionId, log));
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Takes in a `config_option_update` or `current_mode_update` the agent sent on its own. */
  observe(update: { sessionUpdate: string; [key: string]: unknown }): void {
    if (this.applying) return;
    if (update.sessionUpdate === "config_option_update") {
      const options = ConfigOptionsResultSchema.safeParse(update);
      if (options.success) {
        this.current = mergeConfigOptions(
          this.current,
          options.data.configOptions,
          this.effortPolicy,
        );
      }
    } else if (update.sessionUpdate === "current_mode_update") {
      const mode = ModeUpdateSchema.safeParse(update);
      if (mode.success) this.current = withCurrent(this.current, "mode", mode.data.currentModeId);
    }
  }

  private commit(): void {
    this.generation += 1;
    this.dirty = true;
  }

  private async drain(call: ConfigCaller, sessionId: string, log: Logger): Promise<void> {
    while (this.dirty) {
      const generation = this.generation;
      const target = this.desired;
      const targetMapping = this.mapping;
      this.applying = true;
      try {
        await applySelection(
          call,
          sessionId,
          this.current,
          target,
          log,
          (config) => {
            this.current = config;
          },
          this.confirm,
          this.effortPolicy,
        );
      } catch (error) {
        if (generation === this.generation) {
          this.desired = this.applied;
          this.mapping = this.appliedMapping;
        }
        throw error;
      } finally {
        this.applying = false;
      }
      this.applied = target;
      this.appliedMapping = targetMapping;
      if (generation === this.generation) this.dirty = false;
    }
  }
}

/**
 * Moves a session's model, effort and mode to `desired`, one native call at a time. Every
 * completed call is reported through `onStep`, so a failure part-way leaves the caller's view
 * of the agent accurate. With `confirm`, the model and the mode are sent once even when the agent
 * already reports them: its value may be a provisional default that is not part of the session
 * (OpenCode before its catalogue has loaded) and that it replaces with its own default later.
 */
export async function applySelection(
  call: ConfigCaller,
  sessionId: string,
  config: SessionConfig,
  desired: DesiredSelection,
  log: Logger,
  onStep?: (config: SessionConfig) => void,
  confirm = false,
  effortPolicy: EffortPolicy = "fallback",
): Promise<SessionConfig> {
  const attempted = new Set<string>();
  const unsent = new Set<ConfigSlot>(confirm ? ["model", "mode"] : []);
  let current = config;
  for (;;) {
    const next = nextConfigCall(current, desired, log, unsent, effortPolicy);
    if (next === null) return current;
    const key = `${next.slot}=${next.value}`;
    if (attempted.has(key)) {
      if (effortPolicy === "exact") throw settingNotApplied(next.slot, next.value);
      log.warn("the agent did not apply a setting", { slot: next.slot, value: next.value });
      return current;
    }
    attempted.add(key);
    unsent.delete(next.slot);
    const result = await call(next.method, { sessionId, ...next.params });
    const options = ConfigOptionsResultSchema.safeParse(result);
    const confirmEffort = effortPolicy === "exact" && next.slot === "effort";
    if (next.method === "session/set_config_option" && options.success) {
      current = mergeConfigOptions(current, options.data.configOptions, effortPolicy);
    } else if (!confirmEffort) {
      if (
        effortPolicy === "exact" &&
        next.slot === "model" &&
        current.model?.current !== next.value
      ) {
        current = { ...current, effort: null };
      }
      current = withCurrent(current, next.slot, next.value);
    }
    onStep?.(current);
    if (confirmEffort && current.effort?.current !== next.value) {
      throw settingNotApplied("effort", next.value);
    }
  }
}

function settingNotApplied(slot: ConfigSlot, value: string): ProviderError {
  return new ProviderError({
    class: "provider_error",
    message: `the agent did not apply ${slot} "${value}"`,
    retryable: false,
  });
}
