// Runs apps/server from its source, so that a test needs no build. The real entry point only starts
// when it is the program that node was given.
import process from "node:process";
import { fileURLToPath, pathToFileURL, URL } from "node:url";

import { register } from "tsx/esm/api";

const server = new URL("../../../../server/", import.meta.url);
const entry = fileURLToPath(new URL("src/index.ts", server));
process.argv[1] = entry;
register({ tsconfig: fileURLToPath(new URL("tsconfig.json", server)) });
await import(pathToFileURL(entry).href);
