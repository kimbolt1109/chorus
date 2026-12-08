import type { BackendCliId, ConnectionTestResult } from "@/domain/backends/backendModel.js";
import type { EndpointProber } from "@/domain/backends/backendPorts.js";

const DEFAULT_TIMEOUT_MS = 8_000;

/**
 * Asks a provider's model list whether the address answers and the token is accepted. The result
 * is a plain verdict; nothing from the request, the token included, is put into the message.
 */
export class HttpEndpointProber implements EndpointProber {
  private readonly timeoutMs: number;

  constructor(options: { timeoutMs?: number } = {}) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async testConnection(
    input: Parameters<EndpointProber["testConnection"]>[0],
  ): Promise<ConnectionTestResult> {
    const endpoint = buildProbeUrl(input.cliId, input.baseUrl);
    const startedAt = Date.now();
    try {
      const response = await fetch(endpoint, {
        method: "GET",
        headers: buildHeaders(input),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      return verdict(endpoint, response.status, Date.now() - startedAt);
    } catch (error) {
      const latencyMs = Date.now() - startedAt;
      return {
        ok: false,
        statusCode: null,
        latencyMs,
        endpointTested: endpoint,
        message: `Connection failed: ${describeFailure(error)}`,
      };
    }
  }
}

function verdict(endpoint: string, statusCode: number, latencyMs: number): ConnectionTestResult {
  const base = { statusCode, latencyMs, endpointTested: endpoint };
  if (statusCode >= 200 && statusCode < 300) {
    return {
      ...base,
      ok: true,
      message: `Reachable and authenticated (HTTP ${statusCode}) in ${latencyMs}ms.`,
    };
  }
  if (statusCode === 401 || statusCode === 403) {
    return {
      ...base,
      ok: false,
      message: `Endpoint reachable, but token was rejected (HTTP ${statusCode}).`,
    };
  }
  if (statusCode === 404 || statusCode === 405) {
    return {
      ...base,
      ok: true,
      message: `Endpoint host responded (HTTP ${statusCode}; /models listing may not be exposed by this gateway).`,
    };
  }
  return { ...base, ok: false, message: `Endpoint returned HTTP ${statusCode}.` };
}

function buildHeaders(
  input: Parameters<EndpointProber["testConnection"]>[0],
): Record<string, string> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (input.cliId === "claude") {
    headers["anthropic-version"] = "2023-06-01";
    if (input.claudeAuthMode === "api_key") {
      headers["x-api-key"] = input.authToken;
      return headers;
    }
  }
  headers["authorization"] = `Bearer ${input.authToken}`;
  return headers;
}

function buildProbeUrl(cliId: BackendCliId, baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  if (trimmed.endsWith("/models")) {
    return trimmed;
  }
  if (trimmed.endsWith("/v1")) {
    return `${trimmed}/models`;
  }
  return cliId === "claude" ? `${trimmed}/v1/models` : `${trimmed}/models`;
}

function describeFailure(error: unknown): string {
  if (error instanceof Error && error.name === "TimeoutError") {
    return "the endpoint did not answer in time";
  }
  return error instanceof Error ? error.message : String(error);
}
