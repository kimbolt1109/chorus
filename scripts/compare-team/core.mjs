import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { CompareError } from "./errors.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

async function importBuilt(path) {
  const file = resolve(ROOT, path);
  if (!existsSync(file)) {
    throw new CompareError(`${path} is missing; run \`pnpm run build\` first`);
  }
  return import(pathToFileURL(file).href);
}

/** The rules of the experiment, from the built core package. */
export const core = await importBuilt("packages/core/dist/index.js");

export function importServer() {
  return importBuilt("apps/server/dist/index.js");
}
