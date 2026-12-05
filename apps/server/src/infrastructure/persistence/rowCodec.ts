import type { SQLOutputValue } from "node:sqlite";

import { AppError, ValidationError } from "@chorus/core";
import type { z } from "zod";

export type Row = Record<string, SQLOutputValue>;

export function readString(row: Row, column: string): string {
  const value = row[column];
  if (typeof value !== "string") {
    throw new AppError("internal", `Column "${column}" was expected to be text`);
  }
  return value;
}

export function readNumber(row: Row, column: string): number {
  const value = row[column];
  if (typeof value !== "number") {
    throw new AppError("internal", `Column "${column}" was expected to be a number`);
  }
  return value;
}

export function encodePayload(value: unknown): string {
  let json: string | undefined;
  try {
    json = JSON.stringify(value);
  } catch (cause) {
    throw new ValidationError("Value cannot be serialized to JSON", { cause });
  }
  if (json === undefined) {
    throw new ValidationError("Value cannot be serialized to JSON");
  }
  return json;
}

/** Parses stored JSON with the core schema; a failure names the table and the row id. */
export function decodePayload<T>(
  schema: z.ZodType<T>,
  source: { table: string; id: string },
  json: string,
): T {
  const where = `Stored ${source.table} row "${source.id}"`;
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch (cause) {
    throw new AppError("internal", `${where} is not valid JSON`, { cause });
  }
  const result = schema.safeParse(value);
  if (!result.success) {
    const issue = result.error.issues[0];
    const detail =
      issue === undefined ? "unknown issue" : `${issue.path.join(".")}: ${issue.message}`;
    throw new AppError("internal", `${where} failed schema validation (${detail})`, {
      cause: result.error,
    });
  }
  return result.data;
}

/** Parses stored JSON that has no single schema (event payloads). */
export function decodeJson(source: { table: string; id: string }, json: string): unknown {
  try {
    return JSON.parse(json);
  } catch (cause) {
    throw new AppError("internal", `Stored ${source.table} row "${source.id}" is not valid JSON`, {
      cause,
    });
  }
}
