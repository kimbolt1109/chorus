import { describe, expect, it } from "vitest";

import {
  buildOpencodeCatalog,
  flatOpencodeModels,
  parseOpencodeAuthList,
  parseOpencodeModelIds,
} from "@/infrastructure/providers/acp/opencodeCatalog.js";

/** `opencode auth list` on the owner's PC (v2.4.6), vendor and credential names only. */
const AUTH_LIST_LINES = [
  "Alibaba Token Plan  Alibaba Token Plan          stored\r",
  "Coarena             COARENA_API_KEY             environment\r",
  "Google              Google                      stored\r",
  "Google              GEMINI_API_KEY              environment\r",
  "Nvidia              Nvidia                      stored\r",
  "OpenCode            Personal                    stored\r",
  "OpenCode            Personal                    stored\r",
  "OpenCode            Personal                    stored\r",
  "OpenRouter          API key                     stored\r",
  "Z.AI                API key                     stored\r",
];

/** The first two ids of each vendor in `opencode models --standalone` on the same PC. */
const MODEL_LINES = [
  "alibaba-token-plan/deepseek-v4-flash-0731",
  "alibaba-token-plan/deepseek-v4-pro",
  "google/deep-research-max-preview-04-2026",
  "google/deep-research-preview-04-2026",
  "nvidia/google/google-paligemma",
  "nvidia/minimaxai/minimax-m3.1-flash",
  "opencode-go/beam-contributor",
  "opencode-go/claude-haiku-5-5",
  "opencode/big-pickle",
  "opencode/deepseek-v4.1-flash-free",
  "openrouter/~anthropic/claude-fable-latest",
  "openrouter/~anthropic/claude-haiku-latest",
  "zai/glm-4-32b-0414-128k",
  "zai/glm-4.5",
];

describe("parseOpencodeAuthList", () => {
  it("reads the vendor and where the credential comes from, one entry per line", () => {
    const credentials = parseOpencodeAuthList(AUTH_LIST_LINES);
    expect(credentials).toHaveLength(10);
    expect(credentials[0]).toEqual({ vendor: "Alibaba Token Plan", source: "stored" });
    expect(credentials[1]).toEqual({ vendor: "Coarena", source: "environment" });
    expect(credentials[9]).toEqual({ vendor: "Z.AI", source: "stored" });
  });

  it("strips colour codes and skips banners, blank lines and decoration", () => {
    const credentials = parseOpencodeAuthList([
      "\u001b[2mCredentials\u001b[0m",
      "",
      "\u001b[32mOpenRouter\u001b[0m  API key  \u001b[2mstored\u001b[0m",
      "10 credentials",
      "---------------",
    ]);
    expect(credentials).toEqual([{ vendor: "OpenRouter", source: "stored" }]);
  });

  it("accepts a line without a credential name", () => {
    expect(parseOpencodeAuthList(["Google  stored"])).toEqual([
      { vendor: "Google", source: "stored" },
    ]);
  });

  it("finds nothing in an empty or unrecognised listing", () => {
    expect(parseOpencodeAuthList([])).toEqual([]);
    expect(parseOpencodeAuthList(["No credentials found"])).toEqual([]);
    expect(parseOpencodeAuthList(["Google  Google  expired"])).toEqual([]);
  });
});

describe("parseOpencodeModelIds", () => {
  it("keeps provider/model ids once each and drops everything else", () => {
    expect(
      parseOpencodeModelIds([
        "Loading model catalog",
        "\u001b[2mopencode/big-pickle\u001b[0m\r",
        "opencode/big-pickle",
        "openrouter/~anthropic/claude-fable-latest",
        "",
      ]),
    ).toEqual(["opencode/big-pickle", "openrouter/~anthropic/claude-fable-latest"]);
  });
});

describe("buildOpencodeCatalog", () => {
  const catalog = buildOpencodeCatalog(
    parseOpencodeModelIds(MODEL_LINES),
    parseOpencodeAuthList(AUTH_LIST_LINES),
  );

  it("connects a vendor whose credential name matches its id, and OpenCode's own two groups", () => {
    expect(catalog.groups).toEqual([
      { id: "alibaba-token-plan", label: "Alibaba Token Plan", connected: true },
      { id: "google", label: "Google", connected: true },
      { id: "nvidia", label: "Nvidia", connected: true },
      { id: "opencode-go", label: "OpenCode Go", connected: true },
      { id: "opencode", label: "OpenCode", connected: true },
      { id: "openrouter", label: "OpenRouter", connected: true },
      { id: "zai", label: "Z.AI", connected: true },
    ]);
  });

  it("files each model under its provider id and labels it with the model part only", () => {
    const nvidia = catalog.models.find((model) => model.id === "nvidia/google/google-paligemma");
    expect(nvidia).toEqual({
      id: "nvidia/google/google-paligemma",
      label: "google/google-paligemma",
      efforts: [],
      quotaPool: null,
      group: "nvidia",
    });
    expect(
      catalog.models.find((model) => model.id === "opencode-go/claude-haiku-5-5"),
    ).toMatchObject({
      label: "claude-haiku-5-5",
      group: "opencode-go",
    });
    expect(catalog.models).toHaveLength(MODEL_LINES.length);
  });

  it("leaves a vendor without a credential unconnected and lists connected vendors first", () => {
    const withoutNvidia = buildOpencodeCatalog(
      parseOpencodeModelIds(MODEL_LINES),
      parseOpencodeAuthList(AUTH_LIST_LINES.filter((line) => !line.startsWith("Nvidia"))),
    );
    expect(withoutNvidia.groups.map((group) => [group.id, group.connected])).toEqual([
      ["alibaba-token-plan", true],
      ["google", true],
      ["opencode-go", true],
      ["opencode", true],
      ["openrouter", true],
      ["zai", true],
      ["nvidia", false],
    ]);
    expect(withoutNvidia.models.slice(-2).map((model) => model.group)).toEqual([
      "nvidia",
      "nvidia",
    ]);
  });

  it("connects nothing when there is no credential", () => {
    const none = buildOpencodeCatalog(parseOpencodeModelIds(MODEL_LINES), []);
    expect(none.groups.every((group) => !group.connected)).toBe(true);
    expect(none.groups.map((group) => group.id)).toEqual([
      "alibaba-token-plan",
      "google",
      "nvidia",
      "opencode-go",
      "opencode",
      "openrouter",
      "zai",
    ]);
  });

  it("matches a credential by letters and digits only, and prefers the longest vendor", () => {
    const result = buildOpencodeCatalog(
      ["opencode-go/a", "opencode-zen/b", "z-ai/c"],
      [
        { vendor: "OpenCode", source: "stored" },
        { vendor: "OpenCode Go", source: "stored" },
        { vendor: "Z.AI", source: "stored" },
      ],
    );
    expect(result.groups).toEqual([
      { id: "opencode-go", label: "OpenCode Go", connected: true },
      { id: "opencode-zen", label: "OpenCode Zen", connected: true },
      { id: "z-ai", label: "Z.AI", connected: true },
    ]);
  });

  it("does not connect a vendor that merely contains the credential name", () => {
    const result = buildOpencodeCatalog(
      ["my-google/x", "azure-openai/y"],
      [
        { vendor: "Google", source: "stored" },
        { vendor: "OpenAI", source: "stored" },
      ],
    );
    expect(result.groups.map((group) => group.connected)).toEqual([false, false]);
  });

  it("drops a generated id suffix from a group label", () => {
    const result = buildOpencodeCatalog(
      ["switchboard_ad9e2686-5030-4ef6-ba1e-4f480cd05f02/deepseek/deepseek-v4.1-flash"],
      [],
    );
    expect(result.groups).toEqual([
      {
        id: "switchboard_ad9e2686-5030-4ef6-ba1e-4f480cd05f02",
        label: "Switchboard",
        connected: false,
      },
    ]);
    expect(result.models[0]).toMatchObject({ label: "deepseek/deepseek-v4.1-flash" });
  });
});

describe("flatOpencodeModels", () => {
  it("lists each id as its own label, with no group", () => {
    expect(flatOpencodeModels(["opencode/big-pickle"])).toEqual([
      { id: "opencode/big-pickle", label: "opencode/big-pickle", efforts: [], quotaPool: null },
    ]);
  });
});
