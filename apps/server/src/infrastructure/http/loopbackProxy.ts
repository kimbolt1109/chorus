import { ProviderError } from "@chorus/core";

import type {
  PreviewProxyPort,
  PreviewProxyRequest,
  PreviewProxyResponse,
} from "@/domain/preview/previewPort.js";

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;

export interface LoopbackProxyDeps {
  /** Test seam; the global fetch is used otherwise. */
  fetch?: typeof fetch;
  timeoutMs?: number;
  maxResponseBytes?: number;
}

/**
 * One direct hop to a loopback dev server. `redirect: "manual"` is essential: following a redirect
 * here would reach whatever host it names, so the service inspects and rewrites the `Location`.
 */
export function createLoopbackProxy(deps: LoopbackProxyDeps = {}): PreviewProxyPort {
  const run = deps.fetch ?? globalThis.fetch;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxResponseBytes = deps.maxResponseBytes ?? MAX_RESPONSE_BYTES;

  return {
    async fetch(request: PreviewProxyRequest): Promise<PreviewProxyResponse> {
      let response: Response;
      try {
        response = await run(request.url, {
          method: request.method,
          headers: request.headers,
          redirect: "manual",
          signal: AbortSignal.timeout(timeoutMs),
          ...(request.body !== undefined && hasBody(request.method) ? { body: request.body } : {}),
        });
      } catch (error) {
        throw transportFailure("The local preview server could not be reached", error);
      }

      const headers: Record<string, string> = {};
      response.headers.forEach((value, name) => {
        headers[name.toLowerCase()] = value;
      });

      const contentLengthHeader = headers["content-length"];
      if (contentLengthHeader !== undefined) {
        const declared = Number(contentLengthHeader);
        if (Number.isFinite(declared) && declared > maxResponseBytes) {
          void response.body?.cancel().catch(() => undefined);
          throw transportFailure("The local preview server answered with too much data");
        }
      }

      const body = await readBoundedBody(response, maxResponseBytes);
      return { status: response.status, headers, body };
    },
  };
}

async function readBoundedBody(response: Response, maxResponseBytes: number): Promise<Buffer> {
  if (response.body === null) {
    let body: Buffer;
    try {
      body = Buffer.from(await response.arrayBuffer());
    } catch (error) {
      throw transportFailure("The local preview server did not finish its response", error);
    }
    if (body.byteLength > maxResponseBytes) {
      throw transportFailure("The local preview server answered with too much data");
    }
    return body;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value === undefined) continue;
      total += value.byteLength;
      if (total > maxResponseBytes) {
        await reader.cancel().catch(() => undefined);
        throw transportFailure("The local preview server answered with too much data");
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    throw transportFailure("The local preview server did not finish its response", error);
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

function hasBody(method: string): boolean {
  const upper = method.toUpperCase();
  return upper !== "GET" && upper !== "HEAD";
}

function transportFailure(message: string, cause?: unknown): ProviderError {
  return new ProviderError(
    { class: "transport_error", message, retryable: false },
    cause === undefined ? undefined : { cause },
  );
}
