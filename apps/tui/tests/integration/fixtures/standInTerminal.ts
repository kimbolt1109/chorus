import { startServer } from "@/bootstrap/serverProcess.js";

const entry = process.argv[2] ?? "";
await startServer({ entry, env: process.env });
process.stdout.write("STARTED\n");
setInterval(() => undefined, 1_000);
