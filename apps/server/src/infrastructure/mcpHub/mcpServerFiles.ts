import { createHash } from "node:crypto";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  stat,
  unlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";

import { McpServerScopeSchema } from "@chorus/core";
import { z } from "zod";

import type { McpServerRecord, McpServerRecords } from "@/domain/mcpHub/mcpHubPorts.js";

const list = z.array(z.unknown()).optional();

const RecordSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  scope: McpServerScopeSchema,
  project: z.string().nullable(),
  canShare: z.boolean(),
  hash: z.string(),
  place: z.string().nullable().default(null),
  asks: z.string().nullable(),
  unsupported: z.string().nullable(),
  copy: z
    .object({
      init: z.record(z.string(), z.unknown()),
      lists: z.object({
        "tools/list": list,
        "prompts/list": list,
        "resources/list": list,
        "resources/templates/list": list,
      }),
      folder: z.string().nullable(),
    })
    .nullable(),
});

const DAY_MS = 24 * 60 * 60_000;
/** Then the owner has most likely removed the server, or the project. */
const FORGET_AFTER_MS = 30 * DAY_MS;

/**
 * What Uriel knows of the owner's MCP servers, one file for each definition and place. It is only a
 * copy: a file that is missing or cannot be read means that the CLI starts the server and Uriel
 * reads it again.
 */
export class McpServerFiles implements McpServerRecords {
  private forgotAt = -Infinity;

  constructor(
    private readonly folder: string,
    private readonly now: () => number = Date.now,
  ) {}

  /** Every session that has the server reads it, so the file's date tells when it was last there. */
  async read(
    server: Pick<McpServerRecord, "id" | "hash">,
    place: string | null,
  ): Promise<McpServerRecord | null> {
    const name = fileName({ ...server, place });
    const record = await this.readFile(name);
    if (record !== null) {
      const now = new Date(this.now());
      await utimes(join(this.folder, name), now, now).catch(() => undefined);
    }
    return record;
  }

  async save(record: McpServerRecord): Promise<void> {
    await mkdir(this.folder, { recursive: true, mode: 0o700 });
    if (this.now() - this.forgotAt > DAY_MS) await this.forgetUnused();
    const file = join(this.folder, fileName(record));
    const draft = `${file}.${process.pid}.tmp`;
    await writeFile(draft, JSON.stringify(record), { mode: 0o600 });
    try {
      await rename(draft, file);
    } catch (error) {
      await unlink(draft).catch(() => undefined);
      throw error;
    }
  }

  async list(): Promise<McpServerRecord[]> {
    const used = await this.forgetUnused();
    const records = await Promise.all(
      [...used].sort((a, b) => b[1] - a[1]).map(([name]) => this.readFile(name)),
    );
    return records.filter((record) => record !== null);
  }

  /** Removes the files of what no session had for a month; returns when the others were used. */
  private async forgetUnused(): Promise<Map<string, number>> {
    this.forgotAt = this.now();
    const used = new Map<string, number>();
    const names = await readdir(this.folder).catch((): string[] => []);
    for (const name of names.filter((entry) => entry.endsWith(".json"))) {
      const file = join(this.folder, name);
      const at = (await stat(file).catch(() => null))?.mtimeMs;
      if (at === undefined) continue;
      if (this.now() - at < FORGET_AFTER_MS) used.set(name, at);
      else await unlink(file).catch(() => undefined);
    }
    return used;
  }

  private async readFile(name: string): Promise<McpServerRecord | null> {
    try {
      const text = await readFile(join(this.folder, name), "utf8");
      return RecordSchema.parse(JSON.parse(text));
    } catch {
      return null;
    }
  }
}

function fileName({ id, hash, place }: Pick<McpServerRecord, "id" | "hash" | "place">): string {
  const key = JSON.stringify([id, hash, place]);
  return `${createHash("sha256").update(key).digest("hex").slice(0, 32)}.json`;
}
