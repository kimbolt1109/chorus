import { createHash, timingSafeEqual } from "node:crypto";

export function sha256Digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

/** Compares in the same time wherever two values differ, so that the time tells nothing about them. */
export function isSameSecret(left: string, right: string): boolean {
  return timingSafeEqual(sha256Digest(left), sha256Digest(right));
}
