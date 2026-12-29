import { BackendViewSchema, type BackendView } from "@chorus/core";
import { z } from "zod";

import type {
  Backend,
  BackendCliId,
  BackendUpdateInput,
  OfficialAccountSnapshot,
} from "./backendModel.js";
import type { StoredBackend } from "./storedBackend.js";
import type { TokenVault } from "./tokenVault.js";

const OptionsSchema = BackendViewSchema.pick({
  claudeAuthMode: true,
  codexWireApi: true,
  openCodeProtocol: true,
  qwenProtocol: true,
  qwenAuthType: true,
});

const SnapshotSchema = z.object({
  claudeModel: z.string().nullable().optional(),
  codexModel: z.string().nullable().optional(),
  openCodeModel: z.string().nullable().optional(),
  qwenModel: z.string().nullable().optional(),
  qwenAuthType: z.string().nullable().optional(),
});

/** The part of a snapshot that can hold a key. It is stored only as text the vault sealed. */
const SealedPartSchema = z.object({
  claudeEnv: z.record(z.string(), z.unknown()).optional(),
  codexLines: z.record(z.string(), z.string()).optional(),
  codexProviderTables: z.string().optional(),
});
const StoredSnapshotSchema = SnapshotSchema.extend({ sealed: z.string().optional() });

const SNAPSHOT_KEYS: Record<BackendCliId, ReadonlyArray<keyof z.infer<typeof SnapshotSchema>>> = {
  claude: ["claudeModel"],
  codex: ["codexModel"],
  opencode: ["openCodeModel"],
  qwen: ["qwenModel", "qwenAuthType"],
};

const MAX_NAME_LENGTH = 80;
const COPY_SUFFIX = " (Copy)";

/** The per-tool option fields of a validated input, as the one object the store keeps. */
export function optionsOf(
  input: Pick<
    BackendUpdateInput,
    "claudeAuthMode" | "codexWireApi" | "openCodeProtocol" | "qwenProtocol" | "qwenAuthType"
  >,
): Record<string, string> {
  const options: Record<string, string> = {};
  for (const key of Object.keys(OptionsSchema.shape) as Array<keyof typeof OptionsSchema.shape>) {
    const value = input[key];
    if (value !== undefined) {
      options[key] = value;
    }
  }
  return options;
}

/** The option fields stored with a backend. Anything unrecognised in the row is dropped. */
function readOptions(stored: StoredBackend): z.infer<typeof OptionsSchema> {
  const parsed = OptionsSchema.safeParse(stored.options);
  return parsed.success ? parsed.data : {};
}

/** The tool-facing model of a stored backend, with the plaintext token the patchers write. */
export function toBackend(stored: StoredBackend, authToken: string): Backend {
  return {
    id: stored.id,
    cliId: stored.cli,
    name: stored.name,
    baseUrl: stored.baseUrl,
    modelName: stored.modelName,
    authToken,
    maxContextLength: stored.maxContextLength,
    createdAt: stored.createdAt,
    updatedAt: stored.updatedAt,
    ...readOptions(stored),
  };
}

/** What clients see: everything but the token, which arrives already masked. */
export function toBackendView(stored: StoredBackend, authTokenMasked: string): BackendView {
  return {
    id: stored.id,
    cli: stored.cli,
    name: stored.name,
    baseUrl: stored.baseUrl,
    modelName: stored.modelName,
    maxContextLength: stored.maxContextLength,
    authTokenMasked,
    hasAuthToken: stored.tokenCipher !== null,
    createdAt: stored.createdAt,
    updatedAt: stored.updatedAt,
    ...readOptions(stored),
  };
}

/** The name of a clone: "<name> (Copy)", shortened so it still passes the name length rule. */
export function cloneName(name: string): string {
  const room = MAX_NAME_LENGTH - COPY_SUFFIX.length;
  return `${name.length > room ? name.slice(0, room) : name}${COPY_SUFFIX}`;
}

/**
 * The saved settings of one tool. Text that is missing or unreadable means "none"; a sealed part
 * that cannot be unsealed is an error, because the owner's settings would be lost without a word.
 */
export async function openSnapshot(
  text: string | null,
  vault: TokenVault,
): Promise<OfficialAccountSnapshot> {
  const stored = StoredSnapshotSchema.safeParse(text === null ? {} : readJson(text));
  if (!stored.success) return {};
  const { sealed, ...plain } = stored.data;
  if (sealed === undefined) return plain;
  return { ...plain, ...SealedPartSchema.parse(readJson(await vault.unprotect(sealed))) };
}

/** True for the settings a switch kept; an earlier version saved the model alone, unsealed. */
export function isSealedSnapshot(text: string | null): boolean {
  const stored = StoredSnapshotSchema.safeParse(text === null ? {} : readJson(text));
  return stored.success && stored.data.sealed !== undefined;
}

/** The snapshot as stored text, with everything that can hold a key sealed. */
export async function sealSnapshot(
  snapshot: OfficialAccountSnapshot,
  vault: TokenVault,
): Promise<string> {
  const { claudeEnv, codexLines, codexProviderTables, ...plain } = snapshot;
  if (claudeEnv === undefined && codexLines === undefined) return JSON.stringify(plain);
  const sealed = await vault.protect(
    JSON.stringify({ claudeEnv, codexLines, codexProviderTables }),
  );
  return JSON.stringify({ ...plain, sealed });
}

function readJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** The part of Switchboard's saved official settings that belongs to one tool, or null for none. */
export function snapshotForCli(cli: BackendCliId, all: OfficialAccountSnapshot): string | null {
  const own: z.infer<typeof SnapshotSchema> = {};
  for (const key of SNAPSHOT_KEYS[cli]) {
    const value = all[key];
    if (value !== undefined) {
      own[key] = value;
    }
  }
  return Object.keys(own).length === 0 ? null : JSON.stringify(own);
}
