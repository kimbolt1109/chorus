import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";

import { CompareError } from "./errors.mjs";

const HOST = "127.0.0.1";
/** The holder may be busy with a large project; the system still takes the connection for it. */
const ANSWER_MS = 5_000;

/**
 * Holds the experiment for this process, so that two runs never write the same results, and removes
 * what a crash left behind. The holder answers on a local port with its own mark: after a crash
 * nobody does, while a process id may by then belong to another program.
 *
 * @returns {Promise<() => void>} lets the experiment go
 */
export async function holdExperiment(experiment) {
  const file = experiment.runningFile;
  const mark = randomUUID();
  const server = createServer((socket) => {
    socket.on("error", () => undefined);
    socket.end(mark);
  });
  server.listen(0, HOST);
  await once(server, "listening");
  const release = () => server.close();
  const claim = () =>
    writeFileSync(file, JSON.stringify({ port: server.address().port, mark }), { flag: "wx" });
  try {
    mkdirSync(experiment.results, { recursive: true });
    try {
      claim();
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      if (await isHeld(file)) {
        throw new CompareError(
          `This experiment is already running in another window. If you are sure that it is not, delete ${file}.`,
        );
      }
      rmSync(file, { force: true });
      claim();
    }
  } catch (error) {
    release();
    throw error;
  }
  experiment.workFolders.removeLeftovers();
  return () => {
    release();
    rmSync(file, { force: true });
  };
}

/** Whether the process that wrote the file still answers. A file cut off by a crash is nobody's. */
async function isHeld(file) {
  let holder;
  try {
    holder = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return false;
  }
  if (!Number.isInteger(holder?.port)) return false;
  return new Promise((resolve) => {
    let answer = "";
    const socket = connect(holder.port, HOST);
    const settle = (held) => {
      socket.destroy();
      resolve(held);
    };
    socket.setEncoding("utf8").on("data", (text) => (answer += text));
    socket.setTimeout(ANSWER_MS, () => settle(true));
    socket.once("end", () => settle(answer === holder.mark));
    socket.once("error", () => settle(false));
  });
}
