import { TurnItemSchema, type Run, type Thread } from "@chorus/core";

import type { Store } from "@/domain/persistence/store.js";

import { aProject, aRun, aThread } from "./entities.js";
import { createStreamRig } from "./streams.js";

export type FactKind = "rule" | "path" | "todo" | "failing";

/** Something planted in a history that a fresh session would want to know. */
interface Fact {
  kind: FactKind;
  marker: string;
}

export interface GeneratedHistory {
  store: Store;
  thread: Thread;
  /** How many of the planted facts of one kind the text holds, and how many there are. */
  recall(text: string, kind: FactKind): { found: number; planted: number };
}

const WORDS =
  "the parser reads each row and checks its header before the store writes a batch so that a slow disk never blocks the queue while the worker keeps the lock only for a short time and the test covers the empty file the long line and the missing column which failed on the last run because the cache was cold after the restart".split(
    " ",
  );
const STANDING = ["From now on never edit", "Don't touch", "You must always run", "Only use"];

/** A repeatable random source, so a test measures the same history on every run. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A stored thread of realistic shape: the owner's messages with rules given in passing, narration
 * between commands, answers of a page, edits, and a last turn that failed with work left open.
 */
export function generateHistory(turns: number, seed: number): GeneratedHistory {
  const random = seeded(seed);
  const pick = (count: number) => Math.floor(random() * count);
  const normal = () =>
    Math.sqrt(-2 * Math.log(random() || 1e-9)) * Math.cos(2 * Math.PI * random());
  const size = (median: number, spread: number, max: number) =>
    Math.min(max, Math.max(12, Math.round(median * Math.exp(spread * normal()))));
  const prose = (length: number): string => {
    let text = "";
    while (text.length < length) text += `${text === "" ? "" : " "}${WORDS[pick(WORDS.length)]}`;
    return text.slice(0, length);
  };

  const facts: Fact[] = [];
  const paths = new Set<string>();
  const plant = (kind: FactKind, marker: string): string => {
    facts.push({ kind, marker });
    return marker;
  };
  const requestOf = (turn: number): string => {
    if (turn === 1) {
      const rules = [0, 1].map((n) => `Never change ${plant("rule", `rule-1-${n}.db`)}.`);
      return `Build the importer. ${prose(600)} ${rules.join(" ")}`;
    }
    const text = prose(random() < 1 / 15 ? size(2500, 0.5, 9000) : size(140, 0.8, 1500));
    return turn % 9 === 4
      ? `${text} ${STANDING[turn % 4]} ${plant("rule", `rule-${turn}.cfg`)}.`
      : text;
  };

  const { store, unitOfWork } = createStreamRig();
  const thread = aThread();
  unitOfWork.run((tx) => {
    tx.putProject(aProject());
    tx.putThread(thread);
    for (let turn = 1; turn <= turns; turn += 1) {
      const isLast = turn === turns;
      const failed = isLast || (turn > 1 && random() < 0.05);
      const outcome: Partial<Run> = failed
        ? {
            status: "failed",
            failure: { class: "usage_limit", message: "Usage limit reached", retryable: true },
          }
        : {};
      const run = aRun({
        id: `run-${turn}`,
        ordinal: turn,
        input: { text: requestOf(turn), attachments: [] },
        ...outcome,
      });
      tx.putRun(run);
      const put = (item: object) =>
        tx.putItem(thread.id, run.id, TurnItemSchema.parse({ status: "completed", ...item }));
      const say = (id: string, text: string) =>
        put({ type: "assistant_message", id, text, streaming: false });

      for (let step = 0; step < 2 + pick(5); step += 1) {
        say(`note-${step}`, prose(size(110, 0.5, 400)));
        put({
          type: "command",
          id: `command-${step}`,
          command: `rg ${WORDS[step]} src`,
          outputPreview: prose(size(900, 0.8, 8000)),
          exitCode: 0,
        });
      }
      if (random() < 0.6) {
        const path = `src/mod${pick(Math.min(60, 6 + turn / 4))}/file${pick(4)}.ts`;
        paths.add(path);
        put({ type: "file_change", id: "edit", changes: [{ path, kind: "modify" }] });
      }
      if (isLast) {
        const entries = [
          { text: "read the format", status: "completed" },
          { text: plant("todo", `todo-${turn}`), status: "pending" },
        ];
        put({ type: "todo_list", id: "todos", entries });
        put({
          type: "command",
          id: "tests",
          status: "failed",
          command: "pnpm test importer",
          outputPreview: `${prose(500)}\n${plant("failing", `failing-${turn}`)}: quoted fields`,
          exitCode: 1,
        });
      } else if (!failed) {
        say("answer", prose(size(900, 0.6, 5000)));
      }
    }
  });
  for (const path of paths) plant("path", path);

  return {
    store,
    thread,
    recall: (text, kind) => {
      const planted = facts.filter((fact) => fact.kind === kind);
      // A changed file may be named inside its folder's braces: src/mod3/{file1.ts, file2.ts}.
      const said = text.replace(/([^\s;{]+\/)\{([^}]*)\}/g, (_all, folder: string, names: string) =>
        names
          .split(", ")
          .map((name) => folder + name)
          .join("; "),
      );
      const found = planted.filter(({ marker }) =>
        new RegExp(`${marker.replace(/[.\\/]/g, "\\$&")}(?!\\d)`).test(said),
      );
      return { found: found.length, planted: planted.length };
    },
  };
}
