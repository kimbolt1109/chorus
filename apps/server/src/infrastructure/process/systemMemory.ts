import { freemem } from "node:os";

import type { MemoryProbe } from "@/domain/teams/memoryCap.js";

/** The operating system's free memory, in bytes. */
export const systemMemory: MemoryProbe = {
  freeBytes: () => freemem(),
};
