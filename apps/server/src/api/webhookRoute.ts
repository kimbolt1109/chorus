import type { IncomingMessage, ServerResponse } from "node:http";

import type {
  ScheduleServicePort,
  WebhookPayload,
  WebhookTarget,
  WorkflowServicePort,
} from "@/domain/automation/automationPorts.js";
import {
  WEBHOOK_MAX_BODY_BYTES,
  WebhookPolicy,
  flattenHeaders,
  readSignatureHeader,
  verifyWebhookSignature,
} from "@/domain/automation/webhookPolicy.js";
import { getLogger, type Logger } from "@/lib/logger.js";

import { httpStatusForError, PayloadTooLargeError, readBody, sendJson } from "./httpCodec.js";
import { toWireError } from "./rpcRouter.js";

export const HOOKS_PREFIX = "/api/hooks/";

export interface WebhookRouteDeps {
  workflows?: WorkflowServicePort;
  schedules?: ScheduleServicePort;
  policy: WebhookPolicy;
  logger?: Logger;
}

/**
 * `POST /api/hooks/:token`. There is no session token here: a local tool proves itself with the
 * unguessable per-hook token and, when one is configured, an HMAC-SHA256 signature over the body.
 * The body is capped at 256 KiB before it is read, and its text only ever reaches a prompt framed
 * as untrusted data.
 */
export async function handleWebhookRequest(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps: WebhookRouteDeps,
): Promise<boolean> {
  if (req.method !== "POST" || !url.pathname.startsWith(HOOKS_PREFIX)) return false;
  await handleHook(req, res, url, deps);
  return true;
}

async function handleHook(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps: WebhookRouteDeps,
): Promise<void> {
  const logger = deps.logger ?? getLogger("api.webhook");
  const token = url.pathname.slice(HOOKS_PREFIX.length);
  if (token.length === 0 || token.includes("/")) {
    sendJson(res, 404, { error: { code: "not_found", message: "Unknown webhook token" } });
    return;
  }

  const target = findTarget(deps, token);
  if (target === null) {
    sendJson(res, 404, { error: { code: "not_found", message: "Unknown webhook token" } });
    return;
  }

  const retryAfter = deps.policy.admit(target.token);
  if (retryAfter !== null) {
    sendJson(
      res,
      429,
      { error: { code: "rate_limited", message: "Too many webhook requests; try again later" } },
      { "retry-after": String(retryAfter) },
    );
    return;
  }

  let raw: Buffer;
  try {
    raw = await readBody(req, WEBHOOK_MAX_BODY_BYTES);
  } catch (error) {
    if (error instanceof PayloadTooLargeError) {
      sendJson(
        res,
        413,
        { error: { code: "validation", message: error.message } },
        { connection: "close" },
      );
      return;
    }
    throw error;
  }

  if (!verifyWebhookSignature(target.hmacSecret, raw, readSignatureHeader(req.headers))) {
    sendJson(res, 401, { error: { code: "unauthorized", message: "Invalid webhook signature" } });
    return;
  }

  const payload: WebhookPayload = {
    body: raw.toString("utf8"),
    headers: flattenHeaders(req.headers),
  };

  try {
    const dispatch =
      target.kind === "workflow"
        ? await requireWorkflows(deps).triggerByWebhook(target, payload)
        : await requireSchedules(deps).triggerByWebhook(target, payload);
    sendJson(res, 202, { ok: true, status: dispatch.status, id: dispatch.id });
  } catch (error) {
    logger.warn("webhook rejected", { kind: target.kind, targetId: target.targetId, error });
    sendJson(res, httpStatusForError(error), { error: toWireError(error) });
  }
}

function findTarget(deps: WebhookRouteDeps, token: string): WebhookTarget | null {
  return (
    deps.workflows?.findWebhookTarget(token) ?? deps.schedules?.findWebhookTarget(token) ?? null
  );
}

function requireWorkflows(deps: WebhookRouteDeps): WorkflowServicePort {
  if (deps.workflows === undefined) throw new Error("workflows are not wired");
  return deps.workflows;
}

function requireSchedules(deps: WebhookRouteDeps): ScheduleServicePort {
  if (deps.schedules === undefined) throw new Error("schedules are not wired");
  return deps.schedules;
}
