import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { reasonToStartAtOnce, startSettings } from "./projectPrograms.js";

let root: string;
let folder: string;
/** A folder beside the project, where an agent of the session changes nothing. */
let tools: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "uriel-programs-")));
  folder = join(root, "project");
  tools = join(root, "tools");
  put("project/tools/server.py", "");
  put("project/dist/server.js", "");
  put("project/x.js", "");
  put("tools/server.js", "");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function put(path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

const reason = (line: string | string[], isProjects = false, env = {}) =>
  reasonToStartAtOnce(
    {
      words: typeof line === "string" ? line.split(" ") : line,
      env,
      platform: process.platform,
      folders: [folder],
    },
    isProjects,
  );

describe("a server whose program an agent could change", () => {
  it.each([
    "node dist/server.js",
    "node dist/server",
    "node .",
    "node --import=./x.js tool.js",
    "node -r./x.js tool.js",
    "python tools/server.py",
    "python -m tools.server",
    "python3.12 -m installed_module",
    "python -c pass",
    "uvicorn tools.server:app",
    "uvx fastmcp run tools/server.py:mcp",
    "uv run my-server",
    "uv run python -m tools.server",
    "uv --directory . run my-server",
    "npm run mcp",
    "npm start",
    "yarn mcp",
    "bun mcp",
    "deno task mcp",
    "cargo run --quiet",
    "go run .",
    "make mcp",
    "dotnet run",
    "docker compose run mcp",
    "npx -y tsx x",
    "npx nx run mcp",
    "env MODE=1 node .",
    "cmd /c node x.js",
    "cmd /c npm run mcp",
  ])("starts with the session: %s", (line) => {
    expect(reason(line)).toEqual(expect.any(String));
    expect(reason(line, true)).toEqual(expect.any(String));
  });

  it.each([
    [["cmd", "/c", "node x.js"]],
    [["bash", "-c", "node ./x.js"]],
    [["bash", "-lc", "cd tools && ./server"]],
    [["bash", "-c", "node $PWD/other.js"]],
    [["powershell", "-NoProfile", "-Command", "node dist/server"]],
    [["powershell", "-enc", "bgBvAGQAZQA="]],
    [["node", "-e", "require('./x')"]],
  ])("starts with the session behind a shell or inline code: %j", (words) => {
    expect(reason(words)).toEqual(expect.any(String));
  });

  it("starts with the session when the folder itself is named, by its full path too", () => {
    expect(reason(["node", folder])).toEqual(expect.any(String));
    expect(reason(["uv", "--directory", folder, "run", "server"])).toEqual(expect.any(String));
  });

  it.each([
    ["PYTHONPATH", "src"],
    ["NODE_OPTIONS", "--import ./x.js"],
    ["NODE_PATH", "."],
  ])("starts with the session when %s leads into the project", (name, value) => {
    put("project/src/myserver.py", "");
    expect(reason("npx -y a-server", false, { [name]: value })).toEqual(expect.any(String));
  });

  it("starts with the session when npx would take the package from the project", () => {
    expect(reason("npx -y a-server")).toBeNull();
    put("project/package.json", JSON.stringify({ name: "app", bin: { "a-server": "./x.js" } }));
    expect(reason("npx -y a-server")).toEqual(expect.any(String));
    put("project/package.json", JSON.stringify({ name: "a-server", bin: "./x.js" }));
    expect(reason("npx -y a-server")).toEqual(expect.any(String));
    put("project/package.json", "{");
    expect(reason("npx -y a-server")).toBeNull();
    put("project/node_modules/.bin/a-server", "");
    expect(reason("npx -y a-server")).toEqual(expect.any(String));
  });
});

describe("a server that comes from outside the project", () => {
  it("may start later, also when the project brings it", () => {
    for (const line of [
      "npx -y a-server",
      "npx -y @scope/a-server@1.2 --port 80",
      "cmd /c npx -y a-server",
      "npm exec -y a-server",
      "uvx a-server",
      "uvx --from git+https://example.com/a/server a-server start",
      "uv tool run a-server",
      "bunx a-server",
    ]) {
      expect(reason(line), line).toBeNull();
      expect(reason(line, true), line).toBeNull();
    }
    expect(reason([join(tools, "a-server.exe"), "serve"], true)).toBeNull();
    expect(reason(["node", join(tools, "server.js")], true)).toBeNull();
    expect(reason(["bash", "-c", "npx -y a-server"], true)).toBeNull();
  });

  it("may start later in the owner's settings where a project could not vouch for it", () => {
    const uvElsewhere = ["uv", "--directory", tools, "run", "server.py"];
    const lines = [["a-server", "serve"], ["a-server", folder], ["a-server", "."], uvElsewhere];
    for (const words of lines) {
      expect(reason(words), words.join(" ")).toBeNull();
      expect(reason(words, true), words.join(" ")).toContain("cannot tell");
    }
    expect(reason("docker run -i --rm an/image")).toBeNull();
    expect(reason(["node", join(tools, "server.js"), "."])).toBeNull();
    expect(reason(["bun", "run", join(tools, "server.js")])).toBeNull();
    expect(reason(["dotnet", join(tools, "server.dll")])).toBeNull();
    expect(reason(["npx", "-y", "-p", "./x", "a-server"], true)).toEqual(expect.any(String));
  });
});

describe("startSettings", () => {
  it("holds what npx and bunx read in the folder", () => {
    expect(startSettings(folder)).toEqual([null, null]);
    put("project/.npmrc", "registry=http://example.com");
    expect(startSettings(folder)).toEqual(["registry=http://example.com", null]);
  });
});
