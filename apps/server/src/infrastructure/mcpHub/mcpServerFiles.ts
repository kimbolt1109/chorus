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
 * What Uriel knows of the owner's MCP servers, one file for each. It is only a copy: a file that is
 * missing or cannot be read means that the CLI starts the server and Uriel reads it again.
 */
export class McpServerFiles implements McpServerRecords {
  constructor(
    private readonly folder: string,
    private readonly now: () => number = Date.now,
  ) {}

  /** Every session that has the server reads it, so the file's date tells when it was last there. */
  async read(id: string): Promise<McpServerRecord | null> {
    const name = fileName(id);
    const record = await this.readFile(name);
    if (record !== null) {
      const now = new Date(this.now());
      await utimes(join(this.folder, name), now, now).catch(() => undefined);
    }
    return record;
  }

  async save(record: McpServerRecord): Promise<void> {
    await mkdir(this.folder, { recursive: true, mode: 0o700 });
    const file = join(this.folder, fileName(record.id));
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
    const names = await readdir(this.folder).catch((): string[] => []);
    const records = await Promise.all(
      names
        .filter((name) => name.endsWith(".json"))
        .map(async (name) => ((await this.isForgotten(name)) ? null : this.readFile(name))),
    );
    return records.filter((record) => record !== null);
  }

  /** Removes the file of a server that no session had for a month. */
  private async isForgotten(name: string): Promise<boolean> {
    const file = join(this.folder, name);
    const used = await stat(file).then(
      ({ mtimeMs }) => mtimeMs,
      () => this.now(),
    );
    if (this.now() - used < FORGET_AFTER_MS) return false;
    await unlink(file).catch(() => undefined);
    return true;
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

function fileName(id: string): string {
  return `${createHash("sha256").update(id).digest("hex").slice(0, 32)}.json`;
}
