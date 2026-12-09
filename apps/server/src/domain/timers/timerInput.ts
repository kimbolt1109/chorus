import { ValidationError } from "@chorus/core";

import { parseClockTimeString } from "./clockTime.js";
import type { CreateTimerInput, SendNowInput } from "./timerModel.js";

export function parseSendNowInput(raw: unknown): SendNowInput {
  if (typeof raw !== "object" || raw === null) {
    throw new ValidationError("request body must be a JSON object");
  }
  const body = raw as Record<string, unknown>;
  const message = body.message;
  if (typeof message !== "string" || message.trim() === "") {
    throw new ValidationError("message must be a non-empty string");
  }
  const terminalHandles = parseTerminalHandles(body);
  return { message: message.trim(), terminalHandles };
}

export function parseCreateTimerInput(raw: unknown, now: Date = new Date()): CreateTimerInput {
  if (typeof raw !== "object" || raw === null) {
    throw new ValidationError("timer body must be a JSON object");
  }
  const body = raw as Record<string, unknown>;

  const message = body.message;
  if (typeof message !== "string" || message.trim() === "") {
    throw new ValidationError("message must be a non-empty string");
  }

  const terminalHandles = parseTerminalHandles(body);

  // Relative delay mode: e.g. { delayMinutes: 15 }
  if (body.delayMinutes !== undefined) {
    const minutes = body.delayMinutes;
    if (
      typeof minutes !== "number" ||
      !Number.isFinite(minutes) ||
      minutes <= 0 ||
      minutes > 1440
    ) {
      throw new ValidationError("delayMinutes must be a number between 0 and 1440");
    }
    const delayMs = Math.round(minutes * 60 * 1000);
    const target = new Date(now.getTime() + delayMs);
    const h24 = target.getHours();
    return {
      hours: h24 % 12 === 0 ? 12 : h24 % 12,
      minutes: target.getMinutes(),
      ampm: h24 >= 12 ? "PM" : "AM",
      message: message.trim(),
      terminalHandles,
      delayMs,
    };
  }

  // Can accept either separate { hours, minutes, ampm } or single targetTime string
  if (typeof body.targetTime === "string") {
    const parsed = parseClockTimeString(body.targetTime);
    return {
      hours: parsed.hours,
      minutes: parsed.minutes,
      ampm: parsed.ampm,
      message: message.trim(),
      terminalHandles,
    };
  }

  const hours = body.hours;
  const minutes = body.minutes;
  const ampm = body.ampm;

  if (typeof hours !== "number" || typeof minutes !== "number" || typeof ampm !== "string") {
    throw new ValidationError("hours, minutes, and ampm are required");
  }

  const upperAmPm = ampm.toUpperCase();
  if (upperAmPm !== "AM" && upperAmPm !== "PM") {
    throw new ValidationError("ampm must be 'AM' or 'PM'");
  }

  return {
    hours,
    minutes,
    ampm: upperAmPm,
    message: message.trim(),
    terminalHandles,
  };
}

/**
 * Accepts either `terminalHandles: string[]` (one timer can target many terminals
 * across projects) or the legacy singular `terminalHandle: string`. Handles are
 * trimmed, emptied entries rejected, and duplicates collapsed while preserving order.
 */
function parseTerminalHandles(body: Record<string, unknown>): string[] {
  const raw = body.terminalHandles ?? body.terminalHandle;
  const list = Array.isArray(raw) ? raw : [raw];

  const handles: string[] = [];
  for (const entry of list) {
    if (typeof entry !== "string" || entry.trim() === "") {
      throw new ValidationError(
        "terminalHandles must be a non-empty string or an array of non-empty strings",
      );
    }
    const handle = entry.trim();
    if (!handles.includes(handle)) {
      handles.push(handle);
    }
  }

  if (handles.length === 0) {
    throw new ValidationError("at least one terminalHandle is required");
  }
  return handles;
}
