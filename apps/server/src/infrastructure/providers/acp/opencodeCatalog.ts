import { stripVTControlCharacters } from "node:util";

import { EffortSchema, type Effort, type ModelInfo, type ProviderGroup } from "@chorus/core";
import { z } from "zod";

/** One line of `opencode auth list`: a vendor the CLI holds a credential for. */
export interface OpencodeCredential {
  /** The vendor name as the CLI prints it ("OpenCode", "Z.AI", "Alibaba Token Plan"). */
  vendor: string;
  source: "stored" | "environment";
}

export interface OpencodeCatalog {
  models: ModelInfo[];
  groups: ProviderGroup[];
}

const MODEL_LINE = /^[\w.-]+\/\S+$/;
const COLUMN_GAP = /\s{2,}/;
const CREDENTIAL_SOURCES: ReadonlySet<string> = new Set(["stored", "environment"]);
const GENERATED_SUFFIX = /[_-][0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const ModelListSchema = z.object({ data: z.array(z.unknown()) });
const ModelMetadataSchema = z.object({
  providerID: z.string(),
  id: z.string(),
  variants: z.array(z.unknown()).optional(),
});
const VariantSchema = z.object({ id: EffortSchema });

/** The `provider/model` ids `opencode models` prints, in order, once each. */
export function parseOpencodeModelIds(lines: readonly string[]): string[] {
  const ids = new Set<string>();
  for (const line of lines) {
    const text = stripVTControlCharacters(line).trim();
    if (MODEL_LINE.test(text)) ids.add(text);
  }
  return [...ids];
}

/**
 * Reads `opencode auth list`: columns `vendor  credential  stored|environment`, two or more
 * spaces apart. Anything else (banners, blank lines, decoration) is skipped. A vendor with
 * several credentials appears once per credential.
 */
export function parseOpencodeAuthList(lines: readonly string[]): OpencodeCredential[] {
  const credentials: OpencodeCredential[] = [];
  for (const line of lines) {
    const columns = stripVTControlCharacters(line).trim().split(COLUMN_GAP);
    const vendor = columns[0];
    const source = columns.length >= 2 ? columns[columns.length - 1] : undefined;
    if (vendor === undefined || vendor === "" || source === undefined) continue;
    if (!CREDENTIAL_SOURCES.has(source)) continue;
    credentials.push({ vendor, source: source as OpencodeCredential["source"] });
  }
  return credentials;
}

/** Reads only the known variant ids for models from the plain catalogue. */
export function parseOpencodeEfforts(
  lines: readonly string[],
  ids: ReadonlySet<string>,
): Map<string, Effort[]> | null {
  let json: unknown;
  try {
    json = JSON.parse(lines.join("\n"));
  } catch {
    return null;
  }
  const result = ModelListSchema.safeParse(json);
  if (!result.success) return null;

  const byId = new Map<string, Effort[]>();
  for (const entry of result.data.data) {
    const parsed = ModelMetadataSchema.safeParse(entry);
    if (!parsed.success) continue;
    const { providerID, id, variants } = parsed.data;
    const modelId = `${providerID}/${id}`;
    if (!ids.has(modelId)) continue;
    const efforts = new Set(byId.get(modelId));
    for (const variant of variants ?? []) {
      const effort = VariantSchema.safeParse(variant);
      if (effort.success) efforts.add(effort.data.id);
    }
    byId.set(modelId, [...efforts]);
  }
  return byId;
}

/**
 * Splits model ids into vendor groups (the provider id before the first `/`) and marks a group
 * connected when a credential's vendor, lower-cased to letters and digits, equals the group id
 * written the same way or is a prefix of it: "OpenCode" connects `opencode` and `opencode-go`,
 * "Z.AI" connects `zai`. Connected groups, and their models, come first; otherwise the CLI's
 * order is kept.
 */
export function buildOpencodeCatalog(
  ids: readonly string[],
  credentials: readonly OpencodeCredential[],
  effortsById?: ReadonlyMap<string, Effort[]>,
): OpencodeCatalog {
  const order: string[] = [];
  const byGroup = new Map<string, ModelInfo[]>();
  for (const id of ids) {
    const slash = id.indexOf("/");
    const groupId = id.slice(0, slash);
    const label = id.slice(slash + 1);
    let models = byGroup.get(groupId);
    if (models === undefined) {
      models = [];
      byGroup.set(groupId, models);
      order.push(groupId);
    }
    models.push({
      id,
      label,
      efforts: effortsById?.get(id) ?? [],
      quotaPool: null,
      group: groupId,
    });
  }

  const groups = order.map((groupId): ProviderGroup => {
    const credential = matchingCredential(groupId, credentials);
    return {
      id: groupId,
      label: groupLabel(groupId, credential),
      connected: credential !== null,
    };
  });
  groups.sort((a, b) => Number(b.connected) - Number(a.connected));
  const models = groups.flatMap((group) => byGroup.get(group.id) ?? []);
  return { models, groups };
}

/** The same models as one flat list, for when the credential list could not be read. */
export function flatOpencodeModels(
  ids: readonly string[],
  effortsById?: ReadonlyMap<string, Effort[]>,
): ModelInfo[] {
  return ids.map((id) => ({ id, label: id, efforts: effortsById?.get(id) ?? [], quotaPool: null }));
}

function matchingCredential(
  groupId: string,
  credentials: readonly OpencodeCredential[],
): OpencodeCredential | null {
  const group = squash(groupId);
  let best: OpencodeCredential | null = null;
  for (const credential of credentials) {
    const vendor = squash(credential.vendor);
    if (vendor === "" || !group.startsWith(vendor)) continue;
    if (best === null || vendor.length > squash(best.vendor).length) best = credential;
  }
  return best;
}

/** "opencode-go" is "OpenCode Go" when the CLI calls the credential "OpenCode". */
function groupLabel(groupId: string, credential: OpencodeCredential | null): string {
  const words = groupId
    .replace(GENERATED_SUFFIX, "")
    .split(/[-_]+/)
    .filter((word) => word !== "");
  if (words.length === 0) return groupId;
  if (credential !== null) {
    const vendor = squash(credential.vendor);
    for (let count = 1; count <= words.length; count += 1) {
      if (squash(words.slice(0, count).join("")) !== vendor) continue;
      return [credential.vendor, ...words.slice(count).map(capitalize)].join(" ");
    }
  }
  return words.map(capitalize).join(" ");
}

function capitalize(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

function squash(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]/g, "");
}
