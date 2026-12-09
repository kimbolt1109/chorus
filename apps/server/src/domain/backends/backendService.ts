import {
  NotFoundError,
  ValidationError,
  type BackendCli,
  type BackendCliOverview,
  type BackendDraft,
  type BackendTestResult,
  type BackendView,
} from "@chorus/core";

import { getLogger } from "@/lib/logger.js";

import { BACKEND_CLI_IDS, BACKEND_CLI_SPECS, type BackendCliId } from "./backendModel.js";
import {
  cloneName,
  optionsOf,
  parseSnapshot,
  serializeSnapshot,
  toBackend,
  toBackendView,
} from "./backendRecords.js";
import type {
  BackendParams,
  BackendResult,
  BackendServicePort,
  BackendStore,
  SwitchboardSource,
} from "./backendServicePort.js";
import type { CliAdapter, EndpointProber, EnvConflictDetector } from "./backendPorts.js";
import {
  maskSecret,
  validateProviderInput,
  validateProviderUpdateInput,
} from "./backendValidation.js";
import { importSwitchboardState } from "./switchboardImporter.js";
import type { StoredBackend } from "./storedBackend.js";
import type { TokenVault } from "./tokenVault.js";

export interface BackendServiceDeps {
  store: BackendStore;
  vault: TokenVault;
  /** One adapter per tool; each knows where its tool keeps its settings. */
  adapters: Record<BackendCliId, CliAdapter>;
  prober: EndpointProber;
  envDetector: EnvConflictDetector;
  switchboard: SwitchboardSource;
  clock: () => string;
  newId: () => string;
}

const UNREADABLE_TOKEN_MASK = "••••••••";
const REDACTED = "[redacted]";

const log = getLogger("backends");

export class BackendService implements BackendServicePort {
  private readonly deps: BackendServiceDeps;
  /** Masks by sealed text, so a list does not unseal every token again. */
  private readonly masks = new Map<string, string>();

  constructor(deps: BackendServiceDeps) {
    this.deps = deps;
  }

  async list(params: BackendParams<"backends.list">): Promise<BackendResult<"backends.list">> {
    void params;
    const stored = this.deps.store.listBackends();
    const views = await Promise.all(stored.map((backend) => this.viewOf(backend)));
    const clis = await Promise.all(BACKEND_CLI_IDS.map((cli) => this.overviewOf(cli, views)));
    return { clis };
  }

  async save(params: BackendParams<"backends.save">): Promise<BackendResult<"backends.save">> {
    return params.id === undefined
      ? this.create(params.cli, params.draft)
      : this.update(params.cli, params.id, params.draft);
  }

  async remove(
    params: BackendParams<"backends.remove">,
  ): Promise<BackendResult<"backends.remove">> {
    const existing = this.require(params.id);
    const selection = this.deps.store.getBackendSelection(existing.cli);
    if (selection?.mode === "custom" && selection.backendId === existing.id) {
      await this.adapterOf(existing.cli).applyOfficialAccount(
        parseSnapshot(selection.officialSnapshot),
      );
    }
    this.deps.store.removeBackend(existing.id);
    log.info("backend removed", { backendId: existing.id, cli: existing.cli });
    return {};
  }

  async clone(params: BackendParams<"backends.clone">): Promise<BackendResult<"backends.clone">> {
    const source = this.require(params.id);
    const now = this.deps.clock();
    const copy: StoredBackend = {
      ...source,
      id: this.deps.newId(),
      name: cloneName(source.name),
      options: { ...source.options },
      createdAt: now,
      updatedAt: now,
    };
    this.deps.store.saveBackend(copy);
    log.info("backend cloned", { backendId: copy.id, sourceId: source.id, cli: copy.cli });
    return this.viewOf(copy);
  }

  async test(params: BackendParams<"backends.test">): Promise<BackendResult<"backends.test">> {
    const backend = this.require(params.id);
    const authToken = await this.unseal(backend);
    const result = await this.deps.prober.testConnection({
      cliId: backend.cli,
      baseUrl: backend.baseUrl,
      authToken,
      modelName: backend.modelName,
      claudeAuthMode: toBackend(backend, authToken).claudeAuthMode,
    });
    return scrubTestResult(result, authToken);
  }

  async reveal(
    params: BackendParams<"backends.reveal">,
  ): Promise<BackendResult<"backends.reveal">> {
    const backend = this.require(params.id);
    const authToken = await this.unseal(backend);
    log.info("backend token revealed", { backendId: backend.id, cli: backend.cli });
    return { authToken };
  }

  async useEverywhere(
    params: BackendParams<"backends.useEverywhere">,
  ): Promise<BackendResult<"backends.useEverywhere">> {
    const { cli, backendId } = params;
    const adapter = this.adapterOf(cli);
    const current = this.deps.store.getBackendSelection(cli);
    const snapshot = parseSnapshot(current?.officialSnapshot ?? null);

    if (backendId === null) {
      await adapter.applyOfficialAccount(snapshot);
      this.deps.store.saveBackendSelection({
        cli,
        mode: "official",
        backendId: null,
        officialSnapshot: current?.officialSnapshot ?? null,
        updatedAt: this.deps.clock(),
      });
      log.info("tool switched to its official account", { cli });
    } else {
      const backend = this.require(backendId);
      if (backend.cli !== cli) {
        throw new ValidationError(`Backend "${backendId}" belongs to a different tool`);
      }
      const captured = await adapter.applyCustomProvider(
        toBackend(backend, await this.unseal(backend)),
        current?.mode === "custom",
      );
      this.deps.store.saveBackendSelection({
        cli,
        mode: "custom",
        backendId: backend.id,
        officialSnapshot: serializeSnapshot({ ...snapshot, ...captured }),
        updatedAt: this.deps.clock(),
      });
      log.info("tool switched to a backend", { cli, backendId: backend.id });
    }

    const views = await Promise.all(
      this.deps.store.listBackends().map((backend) => this.viewOf(backend)),
    );
    return this.overviewOf(cli, views);
  }

  async signIn(
    params: BackendParams<"backends.signIn">,
  ): Promise<BackendResult<"backends.signIn">> {
    const { launched, message } = await this.adapterOf(params.cli).launchOfficialAuth();
    log.info("tool sign-in requested", { cli: params.cli, launched });
    return { launched, message };
  }

  async importSwitchboard(
    params: BackendParams<"backends.importSwitchboard">,
  ): Promise<BackendResult<"backends.importSwitchboard">> {
    void params;
    const exported = await this.deps.switchboard.read();
    if (exported === null) {
      throw new NotFoundError("Switchboard state file", "~/.switchboard/state.json");
    }
    const result = await importSwitchboardState(
      {
        store: this.deps.store,
        vault: this.deps.vault,
        clock: this.deps.clock,
        newId: this.deps.newId,
        onSealed: (sealed, plain) => this.masks.set(sealed, maskSecret(plain)),
      },
      exported,
    );
    log.info("switchboard import finished", result);
    return result;
  }

  private async create(cli: BackendCli, draft: BackendDraft): Promise<BackendView> {
    const input = validateProviderInput(cli, draft);
    const now = this.deps.clock();
    const sealed = await this.deps.vault.protect(input.authToken);
    this.masks.set(sealed, maskSecret(input.authToken));
    const backend: StoredBackend = {
      id: this.deps.newId(),
      cli,
      name: input.name,
      baseUrl: input.baseUrl,
      modelName: input.modelName,
      maxContextLength: input.maxContextLength,
      options: optionsOf(input),
      tokenCipher: sealed,
      createdAt: now,
      updatedAt: now,
    };
    this.deps.store.saveBackend(backend);
    log.info("backend saved", { backendId: backend.id, cli });
    return this.viewOf(backend);
  }

  private async update(cli: BackendCli, id: string, draft: BackendDraft): Promise<BackendView> {
    const existing = this.require(id);
    if (existing.cli !== cli) {
      throw new ValidationError(`Backend "${id}" belongs to a different tool`);
    }
    const patch = validateProviderUpdateInput(cli, draft);
    let tokenCipher = existing.tokenCipher;
    let authToken: string | null = null;
    if (patch.authToken !== undefined) {
      authToken = patch.authToken;
      tokenCipher = await this.deps.vault.protect(patch.authToken);
      this.masks.set(tokenCipher, maskSecret(patch.authToken));
    }
    const updated: StoredBackend = {
      ...existing,
      name: patch.name ?? existing.name,
      baseUrl: patch.baseUrl ?? existing.baseUrl,
      modelName: patch.modelName ?? existing.modelName,
      maxContextLength:
        patch.maxContextLength === undefined ? existing.maxContextLength : patch.maxContextLength,
      options: { ...existing.options, ...optionsOf(patch) },
      tokenCipher,
      updatedAt: this.deps.clock(),
    };

    const selection = this.deps.store.getBackendSelection(cli);
    if (selection?.mode === "custom" && selection.backendId === id) {
      const plain = authToken ?? (await this.unseal(existing));
      await this.adapterOf(cli).applyCustomProvider(toBackend(updated, plain), true);
    }
    this.deps.store.saveBackend(updated);
    log.info("backend saved", { backendId: id, cli });
    return this.viewOf(updated);
  }

  private async overviewOf(cli: BackendCliId, views: BackendView[]): Promise<BackendCliOverview> {
    const spec = BACKEND_CLI_SPECS[cli];
    const env = await this.adapterOf(cli).inspectEnvironment();
    const selection = this.deps.store.getBackendSelection(cli);
    const own = views.filter((view) => view.cli === cli);
    const active =
      selection?.mode === "custom" && selection.backendId !== null
        ? (own.find((view) => view.id === selection.backendId) ?? null)
        : null;

    const officialSummary =
      env.auth.loggedIn && env.auth.accountLabel !== null
        ? `${spec.officialLabel} (${env.auth.accountLabel})`
        : spec.officialLabel;

    return {
      cli,
      displayName: spec.displayName,
      installed: env.installed,
      version: env.version,
      configPath: env.configPath,
      auth: {
        loggedIn: env.auth.loggedIn,
        accountLabel: env.auth.accountLabel,
        planLabel: env.auth.planLabel,
        method: env.auth.method,
      },
      everywhere:
        active === null
          ? { mode: "official", backendId: null }
          : { mode: "custom", backendId: active.id },
      activeSummary: active === null ? officialSummary : `${active.name} (${active.modelName})`,
      externalOverride: active === null ? env.detectedExternalOverride : null,
      envConflicts: this.deps.envDetector
        .detectForCli(cli)
        .map((conflict) => ({ name: conflict.name, detail: conflict.detail })),
      backends: own,
    };
  }

  private async viewOf(stored: StoredBackend): Promise<BackendView> {
    return toBackendView(stored, await this.maskOf(stored));
  }

  /** The masked token. A token that cannot be unsealed shows a plain mask instead of failing. */
  private async maskOf(stored: StoredBackend): Promise<string> {
    if (stored.tokenCipher === null) {
      return "";
    }
    const known = this.masks.get(stored.tokenCipher);
    if (known !== undefined) {
      return known;
    }
    try {
      const mask = maskSecret(await this.deps.vault.unprotect(stored.tokenCipher));
      this.masks.set(stored.tokenCipher, mask);
      return mask;
    } catch (error) {
      log.warn("backend token could not be unsealed", {
        backendId: stored.id,
        reason: error instanceof Error ? error.message : "unknown",
      });
      return UNREADABLE_TOKEN_MASK;
    }
  }

  private async unseal(stored: StoredBackend): Promise<string> {
    return stored.tokenCipher === null ? "" : this.deps.vault.unprotect(stored.tokenCipher);
  }

  private require(id: string): StoredBackend {
    const stored = this.deps.store.getBackend(id);
    if (stored === null) {
      throw new NotFoundError("Backend", id);
    }
    return stored;
  }

  private adapterOf(cli: BackendCliId): CliAdapter {
    return this.deps.adapters[cli];
  }
}

/** A probe message is built from the endpoint's reply, so the token is cut out of it to be safe. */
function scrubTestResult(result: BackendTestResult, authToken: string): BackendTestResult {
  if (authToken.length === 0) {
    return result;
  }
  return {
    ...result,
    endpointTested: result.endpointTested.replaceAll(authToken, REDACTED),
    message: result.message.replaceAll(authToken, REDACTED),
  };
}
