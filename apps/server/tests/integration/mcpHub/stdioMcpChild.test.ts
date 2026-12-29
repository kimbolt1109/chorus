import { tmpdir } from "node:os";

import { afterEach, describe, expect, it, vi } from "vitest";

import { McpServerLink } from "@/domain/mcpHub/mcpServerLink.js";
import type { McpLaunch } from "@/domain/mcpHub/mcpHubPorts.js";
import { createMcpChildStarter } from "@/infrastructure/mcpHub/stdioMcpChild.js";
import { spawnCli, type CliProcess } from "@/infrastructure/process/cliProcess.js";
import { depsStub } from "@tests/support/adapterDepsStub.js";
import { CollectedStream } from "@tests/support/fakeMcpServer.js";
import { builtLauncher } from "@tests/support/launcher.js";
import { stdioMcpServer } from "@tests/support/stdioMcpServer.js";

const children: CliProcess[] = [];
const links: McpServerLink[] = [];
afterEach(async () => {
  await Promise.all(links.splice(0).map((link) => link.stop()));
  children.length = 0;
});

function aLink(launch: Partial<McpLaunch> = {}): McpServerLink {
  const link = new McpServerLink({
    name: "test",
    launch: () =>
      Promise.resolve({ ...stdioMcpServer, cwd: tmpdir(), env: { ...process.env }, ...launch }),
    start: createMcpChildStarter((options) => {
      const child = spawnCli(options, builtLauncher);
      children.push(child);
      return child;
    }),
    folder: null,
    copy: null,
    keepCallsAlive: false,
    onCopy: () => undefined,
    onAsked: () => undefined,
    logger: depsStub().logger,
  });
  links.push(link);
  return link;
}

let nextId = 1;
async function call(link: McpServerLink, name: string, args: object): Promise<unknown> {
  const stream = new CollectedStream();
  const id = nextId++;
  link.relay(
    { notify: () => undefined },
    { jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } },
    stream,
  );
  await vi.waitUntil(() => stream.ended, { timeout: 20_000 });
  return stream.messages.at(-1);
}

describe("a stdio MCP server started by Uriel", () => {
  it("is read past its greeting, and nothing of its stderr is kept", async () => {
    const link = aLink();
    const copy = await link.readCopy();
    expect(copy.lists["tools/list"]).toHaveLength(4);
    expect(children[0]?.stderrTail()).toBe("");
  });

  it("fails only the call whose result is too large", async () => {
    const link = aLink();
    const [big, small] = await Promise.all([
      call(link, "big", { length: 9 * 1024 * 1024 }),
      call(link, "echo", { text: "still here" }),
    ]);
    expect(big).toMatchObject({
      error: { message: "The result is larger than 8 MB. Ask the tool for less at a time." },
    });
    expect(small).toMatchObject({ result: { content: [{ text: "still here" }] } });
    expect(children).toHaveLength(1);
  });

  it("starts again after it ended by itself", async () => {
    const link = aLink();
    expect(await call(link, "exit", {})).toMatchObject({
      error: { message: 'The MCP server "test" stopped.' },
    });
    expect(await call(link, "echo", { text: "again" })).toMatchObject({
      result: { content: [{ text: "again" }] },
    });
    expect(children).toHaveLength(2);
  });

  it("is gone after it was stopped", async () => {
    const link = aLink();
    await call(link, "echo", { text: "a" });
    await link.stop();
    expect(await children[0]?.exited).toMatchObject({ code: 0 });
  });

  it("is ended when it does not leave by itself", async () => {
    const link = aLink({ env: { ...process.env, STAY: "yes" } });
    await call(link, "echo", { text: "a" });
    await link.stop();
    expect(await children[0]?.exited).not.toMatchObject({ code: 0 });
  });

  it("names a program that does not exist, and not its environment", async () => {
    const link = aLink({ command: "no-such-program-here", env: { SECRET: "do not show" } });
    const answer = JSON.stringify(await call(link, "echo", { text: "a" }));
    if (process.platform === "win32") {
      expect(answer).toContain('The program \\"no-such-program-here\\" was not found.');
    }
    expect(answer).toContain("-32000");
    expect(answer).not.toContain("do not show");
  });
});
