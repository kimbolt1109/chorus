import type { ProviderEntry } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { createDemoData } from "@/features/demo/demoData";

import { modelDisplayName } from "./composerMenus";

/** The demo's Claude provider, with its first model carrying the given label. */
function claudeWithLabel(label: string): { entry: ProviderEntry; modelId: string } {
  const found = createDemoData().shell.providers.find(
    (provider) => provider.profile.id === "claude",
  );
  const model = found?.status?.models[0];
  if (found === undefined || model === undefined) throw new Error("demo data has no Claude model");
  model.label = label;
  return { entry: found, modelId: model.id };
}

describe("modelDisplayName", () => {
  it("uses the label the provider reports for the model", () => {
    const { entry, modelId } = claudeWithLabel("Opus 5.5");
    expect(modelDisplayName(entry, modelId)).toBe("Opus 5.5");
  });

  it("falls back to the model id when there is no label, no such model or no provider", () => {
    const { entry, modelId } = claudeWithLabel("");
    expect(modelDisplayName(entry, modelId)).toBe(modelId);
    expect(modelDisplayName(entry, "not-listed")).toBe("not-listed");
    expect(modelDisplayName(undefined, "gpt-6.2-sol")).toBe("gpt-6.2-sol");
  });
});
