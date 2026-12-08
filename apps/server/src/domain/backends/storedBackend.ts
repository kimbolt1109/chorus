import type { BackendCli } from "@chorus/core";

/** A backend as stored. The token is kept only in encrypted form. */
export interface StoredBackend {
  id: string;
  cli: BackendCli;
  name: string;
  baseUrl: string;
  modelName: string;
  maxContextLength: number | null;
  /** The per-tool option fields of the contract, as one object. */
  options: Record<string, string>;
  /** The token encrypted for this Windows user, or null when none was given. */
  tokenCipher: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Which backend a tool uses everywhere, and the official settings to put back. */
export interface StoredBackendSelection {
  cli: BackendCli;
  mode: "official" | "custom";
  backendId: string | null;
  /** The tool's official model settings saved before the first switch, as JSON text. */
  officialSnapshot: string | null;
  updatedAt: string;
}
