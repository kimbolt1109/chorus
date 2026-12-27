import type { ModelInfo } from "./models.js";
import type { QuotaWindow } from "./profiles.js";

/**
 * Whether use of the model counts against the window: when the window has no pool, when it is the
 * model's own pool, or when the model has none and its name carries the family the window is for
 * (Claude's "Weekly Opus" window and its Opus models).
 */
export function windowBinds(
  window: Pick<QuotaWindow, "pool">,
  model: Pick<ModelInfo, "id"> & Partial<Pick<ModelInfo, "label" | "quotaPool">>,
): boolean {
  if (window.pool === null) return true;
  if (model.quotaPool != null) return window.pool === model.quotaPool;
  return `${model.id} ${model.label ?? ""}`.toLowerCase().includes(window.pool.toLowerCase());
}

/** Whether the window has started again since it was read, so what it says is out of date. */
export function hasReset(window: Pick<QuotaWindow, "resetsAt">, now: number): boolean {
  return window.resetsAt !== null && Date.parse(window.resetsAt) <= now;
}
