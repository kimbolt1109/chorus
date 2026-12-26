import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { OpencodeUsageReader } from "./opencodeUsageReader.js";

/**
 * Odd values in stored messages. They were recorded from the reader that parsed each whole `data`
 * column in JavaScript, so a reader that lets SQLite pick the fields out must agree with it.
 */
const SCHEMA = `
  CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT);
  CREATE TABLE message (
    id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data
  );
  CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT);
  CREATE TABLE session_message (
    id TEXT PRIMARY KEY, session_id TEXT, type TEXT, time_created INTEGER, time_updated INTEGER, data
  );
`;
const AT = 1_764_583_200_000;

let dir: string;
let databaseFile: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "chorus-opencode-values-"));
  databaseFile = join(dir, "opencode.db");
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function write(rows: { legacy?: SQLInputValue[][]; v2?: SQLInputValue[][] }): void {
  const db = new DatabaseSync(databaseFile);
  try {
    db.exec(SCHEMA);
    db.prepare("INSERT INTO session (id, directory) VALUES ('empty-dir', '')").run();
    const legacy = db.prepare(
      "INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)",
    );
    for (const row of rows.legacy ?? []) legacy.run(...row);
    const v2 = db.prepare(
      "INSERT INTO session_message (id, session_id, type, time_created, time_updated, data) VALUES (?, ?, 'assistant', ?, ?, ?)",
    );
    for (const row of rows.v2 ?? []) v2.run(...row);
  } finally {
    db.close();
  }
}

const read = () => new OpencodeUsageReader({ dataDir: dir }).readFile(databaseFile, null);

function message(id: string, data: SQLInputValue, sessionId: SQLInputValue = "s"): SQLInputValue[] {
  return [id, sessionId, AT, AT, data];
}

describe("OpencodeUsageReader and unusual stored values", () => {
  it("counts only numbers as tokens and costs, whatever else is stored there", async () => {
    write({
      legacy: [
        message(
          "types",
          '{"role":"assistant","modelID":"m","cost":true,"tokens":{"input":"5","output":true,"reasoning":-3,"cache":"none"}}',
        ),
        message(
          "numbers",
          '{"role":"assistant","modelID":5,"cost":0.012345678901234567,"tokens":{"input":9007199254740993,"output":1.5,"cache":{"read":1e300,"write":null}}}',
        ),
      ],
    });

    const { rows, skippedLines } = await read();

    expect(rows).toEqual([
      expect.objectContaining({
        messageKey: "numbers",
        model: "unknown",
        inputTokens: 9_007_199_254_740_992,
        outputTokens: 1.5,
        cacheReadTokens: 1e300,
        cacheWriteTokens: 0,
        reportedCostUsd: 0.012345678901234567,
      }),
      expect.objectContaining({
        messageKey: "types",
        model: "m",
        inputTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        reportedCostUsd: null,
      }),
    ]);
    expect(skippedLines).toBe(0);
  });

  it("ignores values that are not assistant messages with a token object", async () => {
    write({
      legacy: [
        message("array", '[{"role":"assistant"}]'),
        message("number", "5"),
        message("null", "null"),
        message("tokens-number", '{"role":"assistant","tokens":7}'),
        message("tokens-array", '{"role":"assistant","tokens":[1]}'),
        message("role-object", '{"role":{"name":"assistant"},"tokens":{}}'),
      ],
    });

    expect(await read()).toMatchObject({ rows: [], skippedLines: 0 });
  });

  it("counts broken JSON, a blob and a missing session id as skipped", async () => {
    write({
      legacy: [
        message("broken", '{"role":"assistant",'),
        message("blob", new Uint8Array([123, 125])),
        message("no-session", "{}", null),
        message("json5", "{role:'assistant'}"),
      ],
    });

    const read1 = await read();

    expect(read1).toMatchObject({ rows: [], skippedLines: 4 });
    expect(read1.cursor.carry).toBe(JSON.stringify({ legacy: AT, v2: null }));
  });

  it("takes the newer table's model from model.id only when model is an object", async () => {
    write({
      legacy: [message("legacy", '{"role":"assistant","model":{"id":"not-used"},"tokens":{}}')],
      v2: [
        message("object", '{"model":{"id":"모델-1","providerID":"p"},"tokens":{"input":1}}'),
        message("text", '{"model":"plain","tokens":{"input":2}}', "empty-dir"),
        message("empty", '{"model":{"id":""},"tokens":{"input":3}}'),
      ],
    });

    const { rows } = await read();

    expect(rows.map((row) => [row.messageKey, row.model, row.inputTokens])).toEqual([
      ["legacy", "unknown", 0],
      ["empty", "unknown", 3],
      ["object", "모델-1", 1],
      ["text", "unknown", 2],
    ]);
    expect(rows.every((row) => row.projectPath === null)).toBe(true);
  });
});
