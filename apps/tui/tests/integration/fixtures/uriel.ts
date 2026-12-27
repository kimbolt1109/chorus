import process from "node:process";

import { runCli } from "@/cli.js";
import { loadConfig } from "@/config.js";

// `uriel` itself, except that TEST_SERVER_URL takes the place of port 4317: an Uriel the owner of
// this computer is using may answer there.
const serverUrl = process.env.TEST_SERVER_URL ?? "";
if (serverUrl === "") throw new Error("TEST_SERVER_URL is not set");
process.exitCode = await runCli(process.argv.slice(2), { ...loadConfig(), serverUrl });
