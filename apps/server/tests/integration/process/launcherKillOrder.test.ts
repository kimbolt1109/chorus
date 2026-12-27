import type { SpawnOptions } from "node:child_process";
import { tmpdir } from "node:os";

import { afterEach, describe, expect, it, vi } from "vitest";

import { spawnCli } from "@/infrastructure/process/cliProcess.js";

import { builtLauncher } from "@tests/support/launcher.js";
import { nodeScript } from "@tests/support/nodeScript.js";

vi.setConfig({ testTimeout: 30_000 });

const { taskkillEndsOnly } = vi.hoisted(() => ({ taskkillEndsOnly: { pid: 0 } }));

/**
 * taskkill /T ends the program before the launcher, so now and then the launcher sees that end and
 * acts on it. Here it always does, because the stand-in for taskkill ends the program alone.
 */
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    spawn: (command: string, args: string[], options: SpawnOptions) =>
      command === "taskkill"
        ? actual.spawn(process.execPath, ["-e", `process.kill(${taskkillEndsOnly.pid})`], options)
        : actual.spawn(command, args, options),
  };
});

/** Leaves a helper whose own parent is gone, prints its id and its own, and ignores its input. */
const SESSION = `
  const { execFileSync } = require('node:child_process');
  const helper = execFileSync(process.execPath, ['-e', \`
    const helper = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', detached: true });
    helper.unref();
    process.stdout.write(String(helper.pid));
  \`], { encoding: 'utf8' });
  process.stdout.write(helper + ' ' + process.pid + '\\n');
  setInterval(() => {}, 1000);
`;

let helper = 0;

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

afterEach(() => {
  if (helper > 0 && isAlive(helper)) process.kill(helper);
});

describe.skipIf(builtLauncher === null)(
  "killing a session that ignored the end of its input",
  () => {
    it("clears what it left running also when the launcher outlives the program", async () => {
      const proc = spawnCli({ ...nodeScript(SESSION), cwd: tmpdir(), env: {} }, builtLauncher);
      for await (const line of proc.lines) {
        [helper, taskkillEndsOnly.pid] = line.split(" ").map(Number) as [number, number];
        break;
      }
      expect(isAlive(helper)).toBe(true);
      proc.write("a prompt");
      await proc.terminate(200);
      await vi.waitFor(() => expect(isAlive(helper)).toBe(false), { timeout: 5000, interval: 25 });
    });
  },
);
