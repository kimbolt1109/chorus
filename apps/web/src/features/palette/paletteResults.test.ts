import { afterEach, expect, it, vi } from "vitest";

import { createDemoData } from "@/features/demo/demoData";
import { withDemoOpenCode } from "@/features/demo/demoModels";

import {
  buildModelResults,
  capModelRows,
  filterResults,
  MODEL_ROW_LIMIT,
  matchingPositions,
  paletteResults,
  type PaletteResult,
} from "./paletteResults";

afterEach(() => {
  history.replaceState(null, "", "/");
});

function result(id: string, title: string, meta?: string): PaletteResult {
  return { id, title, meta, icon: "thread", group: "Threads", run() {} };
}

it("ranks title hits over metadata and prefers matches earlier in the same field", () => {
  const metadata = result("meta", "Replay harness", "sol · chorus");
  const late = result("late", "Track progress for sol");
  const early = result("early", "SOL notes", "sol · chorus");
  expect(filterResults([metadata, late, early], ["sol"])).toEqual([
    { ...early, titleMatches: [0, 1, 2], metaMatches: [] },
    { ...late, titleMatches: [19, 20, 21], metaMatches: [] },
    { ...metadata, titleMatches: [], metaMatches: [0, 1, 2] },
  ]);
});

it("rejects scattered letters in a title and in metadata", () => {
  const pairing = result(
    "pairing",
    "Device tokens for the pairing flow",
    "chorus · opus-5.5 · Claude",
  );
  expect(matchingPositions(pairing.title, "sol")).toEqual([]);
  expect(matchingPositions(pairing.meta ?? "", "sol")).toEqual([]);
  expect(filterResults([pairing], ["sol"])).toEqual([]);
});

it("retains character offsets after Unicode text and matches punctuation literally", () => {
  expect(matchingPositions("İ C++ notes", "c++")).toEqual([2, 3, 4]);
  expect(matchingPositions("No results", "[a-z]")).toEqual([]);
});

it("matches word-start acronyms and highlights the corresponding initials", () => {
  const title = "Backpressure on the thread event stream";
  const match = result("backpressure", title, "chorus");
  expect(filterResults([match], ["BTE"])).toEqual([
    {
      ...match,
      titleMatches: [0, title.indexOf("thread"), title.indexOf("event")],
      metaMatches: [],
    },
  ]);
  expect(matchingPositions(title, "bac")).toEqual([0, 1, 2]);
  expect(matchingPositions(title, "bpe")).toEqual([]);
});

it("prepends shell threads to registered actions and routes a selected thread", () => {
  const { shell } = createDemoData();
  const first = shell.threads[0];
  if (!first) throw new Error("No demo thread");
  const run = vi.fn();
  const action = { id: "create", title: "New thread", icon: "plus" as const, run };
  const results = paletteResults(shell, [action]);
  expect(results[0]).toMatchObject({ group: "Threads", title: first.title });
  expect(results.at(-1)).toMatchObject({ ...action, group: "Actions" });
  results[0]?.run();
  expect(location.pathname).toBe("/t/" + first.id);
  results.at(-1)?.run();
  expect(run).toHaveBeenCalledOnce();
});

it("adds model switch entries under the Models group when a model handler is provided", () => {
  const { shell } = createDemoData();
  const onSelectModel = vi.fn();
  const results = paletteResults(shell, [], onSelectModel);
  const models = results.filter((entry) => entry.group === "Models");
  expect(models.length).toBeGreaterThan(0);
  const codexHigh = models.find(
    (entry) => entry.title.includes("gpt-6.2-sol") && entry.meta?.includes("high"),
  );
  expect(codexHigh).toBeTruthy();
  codexHigh?.run();
  expect(onSelectModel).toHaveBeenCalledWith("codex", { model: "gpt-6.2-sol", effort: "high" });
});

it("lists starred models first, then recent ones by frecency, then the rest as listed", () => {
  const shell = withDemoOpenCode(createDemoData().shell);
  const now = Date.parse("2026-12-09T12:00:00Z");
  const results = buildModelResults(shell, vi.fn(), {
    favorites: [{ profileId: "agy", model: "gemini-4-neon-high" }],
    recents: [
      {
        profileId: "opencode",
        model: "opencode-go/kimi-k2.5",
        lastUsedAt: "2026-12-09T10:00:00Z",
        uses: 1,
      },
      { profileId: "codex", model: "gpt-6.2-sol", lastUsedAt: "2026-12-09T11:30:00Z", uses: 5 },
    ],
    nowMs: now,
  });
  const titles = results.map((entry) => entry.title);
  expect(titles[0]).toBe("Switch this thread to gemini-4-neon-high");
  expect(titles.slice(1, 5).every((title) => title.includes("gpt-6.2-sol"))).toBe(true);
  expect(titles[5]).toBe("Switch this thread to kimi-k2.5");
  // The rest keep the order the providers list them in.
  expect(titles[6]).toBe("Switch this thread to opus-5.5");
});

it("keeps the listed order when nothing is starred or recent", () => {
  const { shell } = createDemoData();
  const plain = buildModelResults(shell, vi.fn());
  const ranked = buildModelResults(shell, vi.fn(), {
    favorites: [],
    recents: [],
    nowMs: Date.now(),
  });
  expect(ranked.map((entry) => entry.id)).toEqual(plain.map((entry) => entry.id));
});

it("caps the model rows at 50 and keeps their order", () => {
  const rows = Array.from({ length: 460 }, (_, index) => index);
  const capped = capModelRows(rows);
  expect(MODEL_ROW_LIMIT).toBe(50);
  expect(capped.shown).toEqual(rows.slice(0, 50));
  expect(capped.hidden).toBe(410);
});

it("hides nothing when the models fit", () => {
  expect(capModelRows([1, 2, 3])).toEqual({ shown: [1, 2, 3], hidden: 0 });
  const exact = Array.from({ length: MODEL_ROW_LIMIT }, (_, index) => index);
  expect(capModelRows(exact)).toEqual({ shown: exact, hidden: 0 });
  expect(capModelRows([])).toEqual({ shown: [], hidden: 0 });
});
