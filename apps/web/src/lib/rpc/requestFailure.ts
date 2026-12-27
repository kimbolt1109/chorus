import { MAY_STILL_WORK } from "@chorus/core";

import { RpcError } from "./createRpcClient";

/** Whether a request went out and no answer came, so that it may have been carried out after all. */
export function isUnanswered(error: unknown): error is RpcError {
  return error instanceof RpcError && (error.code === "timeout" || error.code === "disconnected");
}

/** The notice for a request that brought no result; only a refusal is called a failure. */
export function describeFailure(title: string, error: unknown) {
  if (isUnanswered(error)) {
    return {
      kind: "warning",
      title: "No answer yet",
      message: error.code === "timeout" ? error.message : `${error.message}. ${MAY_STILL_WORK}`,
    } as const;
  }
  return {
    kind: "danger",
    title,
    message: error instanceof Error ? error.message : "Try again.",
  } as const;
}
