import type { ModelUse, ProviderEntry, RecentModel } from "@chorus/core";
import { describe, expect, it } from "vitest";

import { fuzzyMatch } from "./fuzzyMatch";
import { bigCatalogue, demoProvider, demoProviders } from "./modelPicker.fixtures";
import {
  listCheckingTools,
  listOffTools,
  listPickerModels,
  modelKey,
  nextEffort,
  selectionFor,
  startingEffort,
  type PickerModel,
} from "./modelPickerModel";
import {
  buildPickerRows,
  isNavigableRow,
  scoreModel,
  type PickerInput,
  type PickerRow,
} from "./modelPickerRows";

const NOW = Date.parse("2026-12-09T12:00:00Z");
const hoursAgo = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();

function input(models: PickerModel[], overrides: Partial<PickerInput> = {}): PickerInput {
  return {
    models,
    favorites: [],
    recents: [],
    nowMs: NOW,
    selected: null,
    query: "",
    flipped: new Set(),
    allowCustom: false,
    ...overrides,
  };
}

const labels = (rows: PickerRow[]) =>
  rows.map((row) => {
    if (row.kind === "model") return row.item.label;
    if (row.kind === "custom") return `custom:${row.model}`;
    if (row.kind === "note") return `note:${row.text}`;
    return `${row.kind}:${row.label}`;
  });

describe("fuzzyMatch", () => {
  it("returns null when the term is not a subsequence of the text", () => {
    expect(fuzzyMatch("xyz", "claude-opus")).toBeNull();
    expect(fuzzyMatch("opusx", "opus")).toBeNull();
  });

  it("ignores case and reports the matched positions", () => {
    expect(fuzzyMatch("OPUS", "claude-opus-5")?.positions).toEqual([7, 8, 9, 10]);
  });

  it("scores a prefix over a word start over scattered letters", () => {
    const prefix = fuzzyMatch("opus", "opus-5")?.score ?? 0;
    const word = fuzzyMatch("opus", "claude-opus-5")?.score ?? 0;
    const scattered = fuzzyMatch("opus", "oxpxuxs")?.score ?? 0;
    expect(prefix).toBeGreaterThan(word);
    expect(word).toBeGreaterThan(scattered);
  });

  it("scores a consecutive run over the same letters spread out", () => {
    expect(fuzzyMatch("qwen", "qwen3.7-max")?.score).toBeGreaterThan(
      fuzzyMatch("qwen", "q-w-e-n3.7")?.score ?? 0,
    );
  });

  it("finds the best alignment, not the first", () => {
    expect(fuzzyMatch("ab", "a-xxx-ab")?.positions).toEqual([6, 7]);
  });

  it("matches the humps of a camel-case name", () => {
    expect(fuzzyMatch("sh", "SwapHidden")?.positions).toEqual([0, 4]);
    expect(fuzzyMatch("sh", "SwapHidden")?.score).toBeGreaterThan(
      fuzzyMatch("sh", "swaphidden")?.score ?? 0,
    );
  });
});

describe("listPickerModels", () => {
  it("lists one row per model of every enabled profile", () => {
    const providers = demoProviders();
    const disabled = providers.map((entry) =>
      entry.profile.id === "agy"
        ? { ...entry, profile: { ...entry.profile, enabled: false } }
        : entry,
    );
    const ids = listPickerModels(disabled).map((model) => model.profile.id);
    expect(ids).not.toContain("agy");
    expect(ids.filter((id) => id === "claude")).toHaveLength(1);
  });

  it("only lists the profiles asked for", () => {
    const models = listPickerModels(demoProviders(), ["codex"]);
    expect(new Set(models.map((model) => model.profile.id))).toEqual(new Set(["codex"]));
  });

  it("files OpenCode models under their vendor, connected vendors first, label without the vendor", () => {
    const models = listPickerModels([demoProvider("opencode")]);
    const first = models[0];
    expect(first?.groupId).toBe("opencode-go");
    expect(first?.id).toBe("opencode-go/muse-ember-1.1-free");
    expect(first?.label).toBe("muse-ember-1.1-free");
    const lastConnected = models.findLastIndex((model) => model.connected);
    const firstHidden = models.findIndex((model) => !model.connected);
    expect(firstHidden).toBeGreaterThan(lastConnected);
    expect(
      models.filter((model) => !model.connected).every((m) => m.groupId === "alibaba-token-plan"),
    ).toBe(true);
  });

  it("puts a connected vendor ahead of one listed earlier that is not connected", () => {
    const entry = bigCatalogue(6, [
      { id: "alpha", label: "Alpha", connected: false },
      { id: "beta", label: "Beta", connected: true },
    ]);
    const groups = listPickerModels([entry]).map((model) => model.groupId);
    expect(groups).toEqual(["beta", "beta", "beta", "alpha", "alpha", "alpha"]);
  });

  it("treats a model in an unknown vendor as connected", () => {
    const entry = bigCatalogue(2, [{ id: "alpha", label: "Alpha", connected: false }]);
    const status = entry.status;
    if (status === null) throw new Error("no status");
    const stray = { ...entry, status: { ...status, groups: [] } };
    expect(listPickerModels([stray]).every((model) => model.connected)).toBe(true);
  });
});

describe("scoreModel", () => {
  const [model] = listPickerModels([demoProvider("opencode")]).filter(
    (candidate) => candidate.id === "alibaba-token-plan/qwen3.7-max",
  );

  it("needs every term to match some field", () => {
    if (model === undefined) throw new Error("fixture model missing");
    expect(scoreModel(["qwen", "max"], model)).not.toBeNull();
    expect(scoreModel(["qwen", "zzz"], model)).toBeNull();
  });

  it("searches the vendor and the provider as well as the name", () => {
    if (model === undefined) throw new Error("fixture model missing");
    expect(scoreModel(["alibaba", "qwen"], model)).not.toBeNull();
    expect(scoreModel(["opencode", "qwen"], model)).not.toBeNull();
  });
});

describe("buildPickerRows with no query", () => {
  const models = listPickerModels(demoProviders());
  const keyOf = (profileId: string, model: string) => modelKey(profileId, model);
  const favorites: ModelUse[] = [{ profileId: "claude", model: "opus-5.5" }];
  const recents: RecentModel[] = [
    { profileId: "claude", model: "opus-5.5", lastUsedAt: hoursAgo(1), uses: 9 },
    { profileId: "codex", model: "gpt-6.2-sol", lastUsedAt: hoursAgo(3), uses: 4 },
    { profileId: "gone", model: "removed-model", lastUsedAt: hoursAgo(2), uses: 5 },
  ];

  it("starts with Favourites, then Recent without repeating a favourite, then everything", () => {
    const rows = buildPickerRows(input(models, { favorites, recents }));
    const sections = rows
      .filter((row) => row.kind === "heading" && row.profile === undefined)
      .map((row) => (row.kind === "heading" ? row.label : ""));
    expect(sections).toEqual(["Favourites", "Recent", "All models"]);
    const recent = rows.filter((row) => row.kind === "model" && row.key.startsWith("recent:"));
    expect(recent.map((row) => (row.kind === "model" ? row.item.key : ""))).toEqual([
      keyOf("codex", "gpt-6.2-sol"),
    ]);
  });

  it("limits Recent to the five best by frecency", () => {
    const many: RecentModel[] = models.slice(0, 8).map((model, index) => ({
      profileId: model.profile.id,
      model: model.id,
      lastUsedAt: hoursAgo(index + 1),
      uses: 1,
    }));
    const rows = buildPickerRows(input(models, { recents: many }));
    expect(
      rows.filter((row) => row.kind === "model" && row.key.startsWith("recent:")),
    ).toHaveLength(5);
  });

  it("groups All by provider and shows no empty sections without favourites or recents", () => {
    const rows = buildPickerRows(input(models));
    expect(labels(rows).filter((label) => label.startsWith("heading:"))).toEqual([
      "heading:All models",
      "heading:Claude",
      "heading:Codex",
      "heading:Antigravity",
      "heading:OpenCode",
    ]);
  });

  it("hides models of vendors that are not connected behind one counted row", () => {
    const rows = buildPickerRows(input(models));
    const reveal = rows.find(
      (row) => row.kind === "toggle" && row.reveal === false && row.expanded === null,
    );
    expect(reveal?.kind === "toggle" ? reveal.label : "").toBe(
      "Show 5 models from vendors you have not connected",
    );
    expect(labels(rows)).not.toContain("qwen3.7-max");

    const open = buildPickerRows(input(models, { flipped: new Set(["reveal:opencode"]) }));
    expect(labels(open)).toContain("toggle:Alibaba Token Plan");
    expect(labels(open)).toContain("toggle:Hide 5 models from vendors you have not connected");
  });

  it("opens a small vendor and closes a large one, and a flip reverses either", () => {
    const rows = buildPickerRows(input(models));
    expect(labels(rows)).toContain("muse-ember-1.1-free");
    expect(labels(rows)).not.toContain("anthropic/claude-sonnet-5");
    const router = rows.find((row) => row.kind === "toggle" && row.label === "OpenRouter");
    expect(router?.kind === "toggle" ? router.expanded : null).toBe(false);

    const flipped = buildPickerRows(
      input(models, {
        flipped: new Set(["group:opencode:openrouter", "group:opencode:opencode-go"]),
      }),
    );
    expect(labels(flipped)).toContain("anthropic/claude-sonnet-5");
    expect(labels(flipped)).not.toContain("muse-ember-1.1-free");
  });

  it("opens the large vendor that holds the model in use", () => {
    const rows = buildPickerRows(
      input(models, {
        selected: { profileId: "opencode", model: "openrouter/google/gemini-4-flash" },
      }),
    );
    expect(labels(rows)).toContain("google/gemini-4-flash");
  });

  it("renders at most 50 rows of a section and says how many more", () => {
    const models600 = listPickerModels([
      bigCatalogue(300, [{ id: "alpha", label: "Alpha", connected: true }]),
    ]);
    const rows = buildPickerRows(input(models600, { flipped: new Set(["group:opencode:alpha"]) }));
    expect(rows.filter((row) => row.kind === "model")).toHaveLength(50);
    expect(labels(rows)).toContain("note:250 more, keep typing");
  });

  it("marks a starred model wherever it appears, and headings and notes are not navigable", () => {
    const rows = buildPickerRows(input(models, { favorites }));
    const starred = rows.filter((row) => row.kind === "model" && row.favorite);
    expect(starred).toHaveLength(2);
    expect(
      rows.filter(isNavigableRow).some((row) => row.kind !== "model" && row.kind !== "toggle"),
    ).toBe(false);
    expect(rows.filter(isNavigableRow).length).toBeLessThan(rows.length);
  });
});

describe("buildPickerRows with a query", () => {
  const models = listPickerModels(demoProviders());

  it("ranks the better match first and highlights the matched letters", () => {
    const rows = buildPickerRows(input(models, { query: "kimi" }));
    const first = rows.find((row) => row.kind === "model");
    expect(first?.kind === "model" ? first.item.label : "").toBe("kimi-k2.5");
    expect(first?.kind === "model" ? first.labelMatches : []).toEqual([0, 1, 2, 3]);
  });

  it("lists a match from a vendor that is not connected only behind its own row", () => {
    const rows = buildPickerRows(input(models, { query: "qwen3.7-max" }));
    expect(rows.some((row) => row.kind === "model")).toBe(false);
    const reveal = rows.find((row) => row.kind === "toggle");
    expect(reveal?.kind === "toggle" ? reveal.label : "").toBe(
      "Show 1 more from vendors you have not connected",
    );
    const open = buildPickerRows(
      input(models, { query: "qwen3.7-max", flipped: new Set(["reveal:search"]) }),
    );
    expect(
      open.some((row) => row.kind === "model" && row.item.id === "alibaba-token-plan/qwen3.7-max"),
    ).toBe(true);
  });

  it("lifts a starred model over an equal match", () => {
    const plain = buildPickerRows(input(models, { query: "qwen3.7" }));
    const lifted = buildPickerRows(
      input(models, {
        query: "qwen3.7",
        favorites: [{ profileId: "opencode", model: "openrouter/qwen/qwen3.7-plus" }],
      }),
    );
    const top = (rows: PickerRow[]) => labels(rows.filter((row) => row.kind === "model"))[0];
    expect(top(lifted)).toBe("qwen/qwen3.7-plus");
    expect(top(plain)).not.toBeUndefined();
  });

  it("offers the typed text as a model name only when asked and nothing is named that", () => {
    const asked = buildPickerRows(input(models, { query: "my-fine-tune", allowCustom: true }));
    expect(labels(asked)).toEqual(["custom:my-fine-tune"]);
    expect(buildPickerRows(input(models, { query: "my-fine-tune" }))).toEqual([]);
    const exact = buildPickerRows(
      input(models, { query: "opencode-go/kimi-k2.5", allowCustom: true }),
    );
    expect(labels(exact).some((label) => label.startsWith("custom:"))).toBe(false);
  });

  it("keeps filtering 600 models well under a frame", () => {
    const entry = bigCatalogue(600);
    const big = listPickerModels([entry]);
    expect(big).toHaveLength(600);
    // The fastest of 15 runs: other processes on the machine can only add time to a run, never take
    // it away, so the best run is the cost of the search itself.
    const bestMs = (query: string) => {
      const run = () => {
        const started = performance.now();
        buildPickerRows(input(big, { query }));
        return performance.now() - started;
      };
      run();
      return Math.min(...Array.from({ length: 15 }, run));
    };
    // One whole search per sample; a 60 Hz frame is 16.7 ms.
    expect(bestMs("qwen 3")).toBeLessThan(16);
    expect(bestMs("gamma mod")).toBeLessThan(16);
    expect(bestMs("m")).toBeLessThan(16);
  });
});

describe("effort helpers", () => {
  const [claude] = listPickerModels([demoProvider("claude")]);
  if (claude === undefined) throw new Error("fixture model missing");

  it("starts on the model's default effort, or on the current effort of the current model", () => {
    expect(startingEffort(claude, null)).toBe("high");
    expect(
      startingEffort(claude, { profileId: "claude", model: { model: "opus-5.5", effort: "low" } }),
    ).toBe("low");
    expect(
      startingEffort(claude, { profileId: "codex", model: { model: "opus-5.5", effort: "low" } }),
    ).toBe("high");
  });

  it("cycles through the efforts and wraps", () => {
    expect(nextEffort(claude, "high")).toBe("max");
    expect(nextEffort(claude, "max")).toBe("low");
    expect(nextEffort(claude, undefined)).toBe("low");
    const agy = listPickerModels([demoProvider("agy")])[0];
    if (agy === undefined) throw new Error("fixture model missing");
    expect(nextEffort(agy, undefined)).toBeUndefined();
  });

  it("selects the model alone when no effort applies", () => {
    expect(selectionFor(claude, undefined)).toEqual({ model: "opus-5.5" });
    expect(selectionFor(claude, "max")).toEqual({ model: "opus-5.5", effort: "max" });
  });
});

describe("tools that are turned off or still being checked", () => {
  const off = (id: string): ProviderEntry => {
    const entry = demoProvider(id);
    return { ...entry, profile: { ...entry.profile, enabled: false } };
  };
  const unchecked = (id: string): ProviderEntry => ({ ...demoProvider(id), status: null });
  const replayOff: ProviderEntry = {
    ...off("claude"),
    profile: { ...off("claude").profile, id: "replay", kind: "replay", label: "Replay (dev)" },
  };

  it("lists a turned-off tool, never the Replay test tool, and only among the allowed tools", () => {
    const providers = [demoProvider("claude"), off("opencode"), replayOff];
    expect(listOffTools(providers).map((profile) => profile.label)).toEqual(["OpenCode"]);
    expect(listOffTools(providers, ["claude"])).toEqual([]);
    expect(listOffTools(undefined)).toEqual([]);
  });

  it("lists a tool that is on but has not been checked yet", () => {
    const providers = [demoProvider("claude"), unchecked("opencode"), off("codex")];
    expect(listCheckingTools(providers).map((profile) => profile.label)).toEqual(["OpenCode"]);
    expect(listCheckingTools(providers, ["claude"])).toEqual([]);
  });

  it("ends the list with the tools still being checked, then the turned-off ones", () => {
    const rows = buildPickerRows(
      input(listPickerModels([demoProvider("claude")]), {
        checkingTools: [demoProvider("codex").profile],
        offTools: [off("opencode").profile],
      }),
    );
    expect(labels(rows).slice(-3)).toEqual([
      "note:Checking Codex for its models…",
      "heading:Turned off",
      "off:OpenCode",
    ]);
    expect(rows.filter(isNavigableRow).at(-1)?.kind).toBe("off");
  });

  it("shows only the turned-off tools when no tool lists a model", () => {
    const rows = buildPickerRows(input([], { offTools: [off("opencode").profile] }));
    expect(labels(rows)).toEqual(["heading:Turned off", "off:OpenCode"]);
  });

  it("finds a turned-off tool when its name is searched, and leaves it out otherwise", () => {
    const models = listPickerModels([demoProvider("claude")]);
    const offTools = [off("opencode").profile];
    expect(labels(buildPickerRows(input(models, { query: "opencode", offTools })))).toEqual([
      "heading:Turned off",
      "off:OpenCode",
    ]);
    expect(labels(buildPickerRows(input(models, { query: "opus", offTools })))).not.toContain(
      "off:OpenCode",
    );
  });
});
