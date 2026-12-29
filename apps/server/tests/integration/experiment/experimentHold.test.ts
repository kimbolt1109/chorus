import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { experimentGroup, loadScript } from "@tests/support/experimentSide.js";
import { createTempDir, removeTempDirs } from "@tests/support/gitRepo.js";

const FOLDER_MODULE = "../../../../../scripts/compare-team/experiment-folder.mjs";
const HOLD_MODULE = "../../../../../scripts/compare-team/hold.mjs";

interface Experiment {
  runningFile: string;
  workFolders: { create(): string; remove(dir: string): void };
}

vi.setConfig({ testTimeout: 30_000 });

let folder: string;
let temp: string;
let releases: (() => void)[];

beforeEach(() => {
  const root = createTempDir("uriel hold ");
  folder = join(root, "experiment");
  temp = join(root, "temp");
  for (const dir of [folder, temp]) mkdirSync(dir);
  for (const name of ["TEMP", "TMP", "TMPDIR"]) vi.stubEnv(name, temp);
  const task = { id: "t", repo: "C:/x", base: "a", reference: "b", goal: "g", hiddenCheck: "h" };
  const plan = { version: 1, name: "n", seed: "s", group: experimentGroup(), tasks: [task] };
  writeFileSync(join(folder, "plan.json"), JSON.stringify(plan));
  releases = [];
});

afterEach(() => {
  for (const release of releases) release();
  vi.unstubAllEnvs();
  removeTempDirs();
});

async function open(options: { dryRun?: boolean } = {}): Promise<Experiment> {
  const { openExperiment } = await loadScript<{
    openExperiment: (dir: string, given: object) => Experiment;
  }>("experiment-folder.mjs");
  return openExperiment(folder, options);
}

async function hold(experiment: Experiment): Promise<() => void> {
  const { holdExperiment } = await loadScript<{
    holdExperiment: (given: Experiment) => Promise<() => void>;
  }>("hold.mjs");
  const release = await holdExperiment(experiment);
  releases.push(release);
  return release;
}

/** Another process that holds the experiment, makes a work folder and is then killed. */
async function crash(): Promise<string> {
  const url = (path: string) => JSON.stringify(new URL(path, import.meta.url).href);
  const script = `
const { openExperiment } = await import(${url(FOLDER_MODULE)});
const { holdExperiment } = await import(${url(HOLD_MODULE)});
const experiment = openExperiment(${JSON.stringify(folder)});
await holdExperiment(experiment);
process.stdout.write(experiment.workFolders.create() + "\\n");
setInterval(() => undefined, 1000);
`;
  const child = spawn(process.execPath, ["--input-type=module", "--eval", script], {
    stdio: ["ignore", "pipe", "inherit"],
    windowsHide: true,
  });
  const dir = await new Promise<string>((resolve) => {
    child.stdout.setEncoding("utf8").once("data", (text: string) => resolve(text.trim()));
  });
  await expect(open().then(hold)).rejects.toThrow("already running in another window");
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGKILL");
  await exited;
  return dir;
}

describe("holding an experiment", () => {
  it("lets one run in at a time, a dry run included, and names the file to delete", async () => {
    const release = await hold(await open());
    for (const dryRun of [false, true]) {
      await expect(open({ dryRun }).then(hold)).rejects.toThrow(
        `already running in another window. If you are sure that it is not, delete ${join(folder, "running.json")}.`,
      );
    }
    release();
    await hold(await open({ dryRun: true }));
  });

  it("ends with a crash, and the next run removes the copies that were left behind", async () => {
    const left = await crash();
    writeFileSync(join(left, "answer.txt"), "right");
    const release = await hold(await open());
    expect(existsSync(left)).toBe(false);
    release();
    expect(existsSync(join(folder, "running.json"))).toBe(false);
    expect(existsSync(join(folder, "work-folders.json"))).toBe(false);
  });

  it("is not kept by a program that has taken over the number since", async () => {
    const other = createServer((socket) => socket.end("something else"));
    await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
    const { port } = other.address() as AddressInfo;
    for (const left of [JSON.stringify({ port, mark: "gone" }), '{"pid": 4}', ""]) {
      const experiment = await open();
      writeFileSync(experiment.runningFile, left);
      (await hold(experiment))();
    }
    other.close();
  });
});

describe("the temporary folders of an experiment", () => {
  it("are written down for as long as they exist", async () => {
    const { workFolders } = await open();
    const list = () =>
      JSON.parse(readFileSync(join(folder, "work-folders.json"), "utf8")) as string[];
    const [first, second] = [workFolders.create(), workFolders.create()];
    expect(list()).toEqual([first, second]);
    workFolders.remove(first);
    expect(existsSync(first)).toBe(false);
    expect(list()).toEqual([second]);
  });

  it("are the only ones that are ever removed", async () => {
    const experiment = await open();
    const own = mkdtempSync(join(temp, "notes-"));
    writeFileSync(join(folder, "work-folders.json"), JSON.stringify([own, "ws-relative"]));
    await hold(experiment);
    expect(existsSync(own)).toBe(true);
    expect(existsSync(join(folder, "work-folders.json"))).toBe(false);
  });
});
