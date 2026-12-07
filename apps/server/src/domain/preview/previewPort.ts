import type { LocalPreviewSession, RpcParams, RpcResult } from "@chorus/core";

export type LocalServerCandidate = RpcResult<"preview.listLocalServers">[number];

export interface PreviewProxyRequest {
  /** Absolute loopback URL already validated by the service. */
  url: string;
  method: string;
  /** Headers already stripped of Chorus credentials. */
  headers: Record<string, string>;
  body?: Buffer;
}

export interface PreviewProxyResponse {
  status: number;
  /** Lower-cased header names; repeated headers are joined with ", ". */
  headers: Record<string, string>;
  body: Buffer;
}

/** The single HTTP hop the preview makes; redirects are never followed here. */
export interface PreviewProxyPort {
  fetch(request: PreviewProxyRequest): Promise<PreviewProxyResponse>;
}

export interface LocalServerScannerPort {
  /** Listening loopback ports other than Chorus's own; `[]` when the scan fails. */
  scan(): Promise<LocalServerCandidate[]>;
}

export interface PreviewRequestInput {
  method: string;
  /** The path under the proxy prefix; always starts with "/". */
  path: string;
  search: string;
  headers: Record<string, string>;
  body?: Buffer;
}

export interface PreviewServicePort {
  listLocalServers(): Promise<RpcResult<"preview.listLocalServers">>;
  open(params: RpcParams<"preview.open">, deviceId?: string | null): LocalPreviewSession;
  close(params: RpcParams<"preview.close">): { ok: true };
  getSession(sessionId: string): LocalPreviewSession | null;
  /** Verifies and consumes a short-lived single-use bootstrap grant for `sessionId`. */
  consumeGrant(sessionId: string, grant: string): { deviceId: string | null } | null;
  /** One proxied request with framing headers stripped and redirects re-validated. */
  proxy(sessionId: string, request: PreviewRequestInput): Promise<PreviewProxyResponse>;
}
