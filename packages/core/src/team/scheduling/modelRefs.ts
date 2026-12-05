import type { ModelRef } from "../../provider/models.js";

/** Two refs name the same model when profile and model match; effort does not make a new model. */
export function isSameModelRef(first: ModelRef, second: ModelRef): boolean {
  return first.profileId === second.profileId && first.model === second.model;
}
