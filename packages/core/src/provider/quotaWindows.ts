import type { ModelInfo } from "./models.js";
import type { QuotaWindow } from "./profiles.js";

/** Claude's families of models, some of which have a weekly window of their own. */
const FAMILY = /opus|sonnet|haiku|fable/;

/** "Opus 5.5" and "claude-opus-5-5" are written alike, so that one can be found in the other. */
function plainName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
}

/**
 * Whether use of the model counts against the window: when the window has no pool, when it is the
 * model's own pool, or when the model has none and its name carries the family the window is for
 * (Claude's "Weekly Opus" window and its Opus models). A name that tells no family may be any.
 */
export function windowBinds(
  window: Pick<QuotaWindow, "pool">,
  model: Pick<ModelInfo, "id"> & Partial<Pick<ModelInfo, "label" | "quotaPool" | "resolvedModel">>,
): boolean {
  if (window.pool === null) return true;
  if (model.quotaPool != null) return window.pool === model.quotaPool;
  const pool = plainName(window.pool);
  const name = plainName([model.id, model.label, model.resolvedModel].join(" "));
  return name.includes(pool) || (FAMILY.test(pool) && !FAMILY.test(name));
}

/** Whether the window has started again since it was read, so what it says is out of date. */
export function hasReset(window: Pick<QuotaWindow, "resetsAt">, now: number): boolean {
  return window.resetsAt !== null && Date.parse(window.resetsAt) <= now;
}
