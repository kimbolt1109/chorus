import type { BackendRpc } from "@chorus/core";
import type { z } from "zod";

import type { Store } from "@/domain/persistence/store.js";

import type { BackendCliId, OfficialAccountSnapshot } from "./backendModel.js";

type BackendRpcName = keyof typeof BackendRpc;

/** The part of the store the backends service and the Switchboard import use. */
export type BackendStore = Pick<
  Store,
  | "listBackends"
  | "getBackend"
  | "saveBackend"
  | "removeBackend"
  | "getBackendSelection"
  | "saveBackendSelection"
>;

/** The parsed params of one backend RPC method, straight from the contract schema. */
export type BackendParams<Name extends BackendRpcName> = z.input<(typeof BackendRpc)[Name][0]>;

/** The result of one backend RPC method, straight from the contract schema. */
export type BackendResult<Name extends BackendRpcName> = z.infer<(typeof BackendRpc)[Name][1]>;

/** One method per `backends.*` RPC name, taking the parsed params and returning the result. */
export interface BackendServicePort {
  list(params: BackendParams<"backends.list">): Promise<BackendResult<"backends.list">>;
  save(params: BackendParams<"backends.save">): Promise<BackendResult<"backends.save">>;
  remove(params: BackendParams<"backends.remove">): Promise<BackendResult<"backends.remove">>;
  clone(params: BackendParams<"backends.clone">): Promise<BackendResult<"backends.clone">>;
  test(params: BackendParams<"backends.test">): Promise<BackendResult<"backends.test">>;
  /** The only method that returns a plaintext token. The router refuses it for paired devices. */
  reveal(params: BackendParams<"backends.reveal">): Promise<BackendResult<"backends.reveal">>;
  useEverywhere(
    params: BackendParams<"backends.useEverywhere">,
  ): Promise<BackendResult<"backends.useEverywhere">>;
  /** Opens the tool's own sign-in for its official account; the result says whether a window opened. */
  signIn(params: BackendParams<"backends.signIn">): Promise<BackendResult<"backends.signIn">>;
  importSwitchboard(
    params: BackendParams<"backends.importSwitchboard">,
  ): Promise<BackendResult<"backends.importSwitchboard">>;
}

/** What the Switchboard app left behind, as found on disk and not yet checked field by field. */
export interface SwitchboardExport {
  /** Every object under `profiles`, tokens in plaintext. Entries that are not objects are counted in `malformed`. */
  profiles: Record<string, unknown>[];
  malformed: number;
  selections: Partial<
    Record<BackendCliId, { mode: "official" | "custom"; profileId: string | null }>
  >;
  officialSnapshots: OfficialAccountSnapshot;
}

/** Reads Switchboard's saved state. Null when Switchboard has never saved anything. */
export interface SwitchboardSource {
  read(): Promise<SwitchboardExport | null>;
}
