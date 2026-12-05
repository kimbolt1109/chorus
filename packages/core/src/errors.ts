import type { Failure } from "./provider/turnItems.js";

export type ErrorCode =
  "not_found" | "validation" | "conflict" | "unsupported" | "provider" | "internal";

/** Root of every Chorus error. Raise deep; catch only at a boundary (API handler, CLI main). */
export class AppError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = new.target.name;
    this.code = code;
  }
}

export class NotFoundError extends AppError {
  constructor(what: string, id: string) {
    super("not_found", `${what} "${id}" was not found`);
  }
}

export class ValidationError extends AppError {
  constructor(message: string, options?: { cause?: unknown }) {
    super("validation", message, options);
  }
}

/** The request is valid but conflicts with current state (e.g. a turn is already running). */
export class ConflictError extends AppError {
  constructor(message: string) {
    super("conflict", message);
  }
}

/** A capability the provider does not have was used. */
export class UnsupportedError extends AppError {
  constructor(operation: string, profileId: string) {
    super("unsupported", `${operation} is not supported by provider profile "${profileId}"`);
  }
}

/** A provider CLI failed; `failure` carries the classified, redacted reason. */
export class ProviderError extends AppError {
  readonly failure: Failure;
  constructor(failure: Failure, options?: { cause?: unknown }) {
    super("provider", failure.message, options);
    this.failure = failure;
  }
}
