import { nodeScript } from "./nodeScript.js";

/**
 * A small MCP server over stdio. Tools: `echo` answers its text, `where` its folder and the asked
 * variables, `big` that many characters, `exit` ends the process without an answer. With STAY set
 * it does not end when its input does, as many servers do that hold a connection.
 */
const SOURCE = `
  const say = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");
  const text = (value) => ({ content: [{ type: "text", text: value }] });
  const tools = {
    echo: ({ text: value }) => text(value),
    where: ({ names }) => text(JSON.stringify({
      cwd: process.cwd(),
      env: Object.fromEntries(names.map((name) => [name, process.env[name] ?? null])),
    })),
    big: ({ length }) => text("x".repeat(length)),
    exit: () => process.exit(3),
  };
  console.log("a greeting that is not a message");
  console.error("a secret on stderr");
  require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) return;
    if (method === "initialize") {
      say({ id, result: {
        protocolVersion: "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "test", version: "1" },
      } });
    } else if (method === "tools/list") {
      const list = Object.keys(tools).map((name) => ({ name, inputSchema: { type: "object" } }));
      say({ id, result: { tools: list } });
    } else if (method === "tools/call") {
      say({ id, result: tools[params.name](params.arguments) });
    } else say({ id, error: { code: -32601, message: "Method not found" } });
  }).on("close", () => {
    if (process.env.STAY) setInterval(() => {}, 1000);
    else process.exit(0);
  });
`;

export const stdioMcpServer = nodeScript(SOURCE);
