import { AppError } from "@chorus/core";

/** Runs `fn`, which must throw an AppError, and returns it for inspection. */
export function appErrorFrom(fn: () => unknown): AppError {
  try {
    fn();
  } catch (error) {
    if (error instanceof AppError) return error;
    throw new Error(`Expected an AppError but got ${String(error)}`);
  }
  throw new Error("Expected the function to throw an AppError");
}
