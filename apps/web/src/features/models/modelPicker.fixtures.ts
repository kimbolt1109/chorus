import type { ModelInfo, ProviderEntry } from "@chorus/core";

import { createDemoData } from "@/features/demo/demoData";
import { withDemoOpenCode } from "@/features/demo/demoModels";

/** The demo tools with OpenCode connected, as demo mode shows them. */
export function demoProviders(): ProviderEntry[] {
  return withDemoOpenCode(createDemoData().shell).providers;
}

export function demoProvider(id: string): ProviderEntry {
  const entry = demoProviders().find(({ profile }) => profile.id === id);
  if (entry === undefined) throw new Error(`demo data has no ${id} provider`);
  return entry;
}

/** The demo OpenCode entry with its catalogue swapped: `count` models spread over `vendors`. */
export function bigCatalogue(
  count: number,
  vendors: { id: string; label: string; connected: boolean }[] = [
    { id: "alpha", label: "Alpha Cloud", connected: true },
    { id: "beta", label: "Beta Labs", connected: true },
    { id: "gamma", label: "Gamma Plan", connected: false },
  ],
): ProviderEntry {
  const entry = demoProvider("opencode");
  if (entry.status === null) throw new Error("demo OpenCode has no status");
  const models: ModelInfo[] = Array.from({ length: count }, (_, index) => {
    const vendor = vendors[index % vendors.length];
    const name = `model-${String(index).padStart(3, "0")}${index % 7 === 0 ? "-qwen" : ""}`;
    return {
      id: `${vendor?.id}/${name}`,
      label: name,
      efforts: [],
      quotaPool: null,
      group: vendor?.id,
    };
  });
  return { ...entry, status: { ...entry.status, models, groups: vendors } };
}
