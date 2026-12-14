import type { ModelRef, ProviderEntry } from "@chorus/core";

/** Vendor and effort for a selected OpenCode route, with the saved id when its catalogue is gone. */
export function describeOpencodeModel(
  ref: ModelRef,
  entry: ProviderEntry | undefined,
): { name: string; detail: string; label: string } | null {
  if (entry === undefined ? !ref.model.includes("/") : entry.profile.flavor !== "opencode") {
    return null;
  }

  const model = entry?.status?.models.find(({ id }) => id === ref.model);
  const name = model?.label || ref.model;
  const group = model?.group;
  const vendor = entry?.status?.groups?.find(({ id }) => id === group)?.label ?? group;
  const effort =
    ref.effort ?? (model !== undefined && model.efforts.length > 0 ? "Default" : undefined);
  const detail = [vendor, effort === undefined ? undefined : `${effort} effort`]
    .filter(Boolean)
    .join(" · ");
  return { name, detail, label: detail === "" ? name : `${name} (${detail})` };
}
