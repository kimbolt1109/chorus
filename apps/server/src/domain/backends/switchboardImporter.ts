import { ValidationError } from "@chorus/core";

import { BACKEND_CLI_IDS, type BackendCliId, type BackendInput } from "./backendModel.js";
import { optionsOf, snapshotForCli } from "./backendRecords.js";
import type { BackendStore, SwitchboardExport } from "./backendServicePort.js";
import { isCliId, validateProviderInput } from "./backendValidation.js";
import type { StoredBackend } from "./storedBackend.js";
import type { TokenVault } from "./tokenVault.js";

export interface SwitchboardImportDeps {
  store: BackendStore;
  vault: TokenVault;
  clock: () => string;
  newId: () => string;
  /** Called with each token right after it is sealed, so the caller can keep its mask. */
  onSealed: (sealed: string, plain: string) => void;
}

interface ImportCandidate {
  sourceId: string;
  cli: BackendCliId;
  input: BackendInput;
}

/**
 * Brings Switchboard's providers and "use everywhere" choices into the store. Tokens are sealed on
 * the way in. A provider that is already here (same tool, name, address and model) is skipped, so
 * running the import twice adds nothing. The tools' own settings files are not touched: Switchboard
 * already wrote them.
 */
export async function importSwitchboardState(
  deps: SwitchboardImportDeps,
  exported: SwitchboardExport,
): Promise<{ imported: number; skipped: number }> {
  const known = deps.store.listBackends();
  const importedIds = new Map<string, string>();
  let imported = 0;
  let skipped = exported.malformed;

  for (const record of exported.profiles) {
    const candidate = readCandidate(record);
    if (candidate === null) {
      skipped += 1;
      continue;
    }
    const duplicate = known.find((backend) => isSameProvider(backend, candidate));
    if (duplicate !== undefined) {
      importedIds.set(candidate.sourceId, duplicate.id);
      skipped += 1;
      continue;
    }

    const now = deps.clock();
    const sealed = await deps.vault.protect(candidate.input.authToken);
    deps.onSealed(sealed, candidate.input.authToken);
    const backend: StoredBackend = {
      id: deps.newId(),
      cli: candidate.cli,
      name: candidate.input.name,
      baseUrl: candidate.input.baseUrl,
      modelName: candidate.input.modelName,
      maxContextLength: candidate.input.maxContextLength,
      options: optionsOf(candidate.input),
      tokenCipher: sealed,
      createdAt: now,
      updatedAt: now,
    };
    deps.store.saveBackend(backend);
    known.push(backend);
    importedIds.set(candidate.sourceId, backend.id);
    imported += 1;
  }

  mapSelections(deps, exported, importedIds);
  return { imported, skipped };
}

/** A tool already set to a backend in Chorus keeps that choice. */
function mapSelections(
  deps: SwitchboardImportDeps,
  exported: SwitchboardExport,
  importedIds: ReadonlyMap<string, string>,
): void {
  for (const cli of BACKEND_CLI_IDS) {
    const selection = exported.selections[cli];
    if (selection === undefined || selection.mode !== "custom" || selection.profileId === null) {
      continue;
    }
    const backendId = importedIds.get(selection.profileId);
    const current = deps.store.getBackendSelection(cli);
    if (backendId === undefined || current?.mode === "custom") {
      continue;
    }
    deps.store.saveBackendSelection({
      cli,
      mode: "custom",
      backendId,
      officialSnapshot:
        current?.officialSnapshot ?? snapshotForCli(cli, exported.officialSnapshots),
      updatedAt: deps.clock(),
    });
  }
}

function readCandidate(record: Record<string, unknown>): ImportCandidate | null {
  const sourceId = record["id"];
  const cli = record["cliId"];
  if (typeof sourceId !== "string" || sourceId.length === 0 || !isCliId(cli)) {
    return null;
  }
  try {
    return { sourceId, cli, input: validateProviderInput(cli, record) };
  } catch (error) {
    if (error instanceof ValidationError) {
      return null;
    }
    throw error;
  }
}

function isSameProvider(backend: StoredBackend, candidate: ImportCandidate): boolean {
  return (
    backend.cli === candidate.cli &&
    backend.name === candidate.input.name &&
    backend.baseUrl === candidate.input.baseUrl &&
    backend.modelName === candidate.input.modelName
  );
}
