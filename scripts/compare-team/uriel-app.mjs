import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { importServer } from "./core.mjs";

const HISTORY_PAGE = 50;
const refuse = (what) => async () => {
  throw new Error(`${what} is not available in the experiment`);
};

/**
 * Starts Uriel's server on a data folder of its own inside `dir`, with nothing in the background.
 * The agents still sign in as the owner, through `env`; Uriel itself gets an empty home, so it reads
 * and writes no settings or records of the owner's tools.
 *
 * @param {{ dir: string, env: NodeJS.ProcessEnv, replayScenarios?: object[] }} options
 */
export async function startUriel({ dir, env, replayScenarios }) {
  const { createChorusApp } = await importServer();
  const homeDir = join(dir, "home");
  mkdirSync(homeDir, { recursive: true });
  const app = createChorusApp({
    config: {
      port: 0,
      host: "127.0.0.1",
      dataDir: join(dir, "data"),
      logLevel: "error",
      sessionToken: randomBytes(32).toString("base64url"),
      webDir: null,
      publicUrl: "http://127.0.0.1",
      homeDir,
      env,
    },
    homeDir,
    startBackgroundWork: false,
    commandRunner: {
      run: async () => ({ found: false, exitCode: null, stdout: "", stderr: "" }),
      launchInteractiveAuth: refuse("signing in"),
    },
    tokenVault: { protect: refuse("the token vault"), unprotect: refuse("the token vault") },
    timerConsoles: {
      listTerminals: async () => [],
      list: async () => [],
      send: refuse("a terminal"),
      focus: async () => false,
    },
    ...(replayScenarios === undefined ? {} : { replayScenarios }),
  });
  try {
    await new Promise((resolve, reject) => {
      app.server.once("error", reject);
      app.server.listen(0, "127.0.0.1", resolve);
    });
    const { port } = app.server.address();
    const token = encodeURIComponent(app.sessionToken);
    const client = await connect(`ws://127.0.0.1:${port}/ws?token=${token}`);
    return {
      ...client,
      close: async () => {
        client.close();
        await app.close();
      },
    };
  } catch (error) {
    await app.close();
    throw error;
  }
}

async function connect(url) {
  const socket = new WebSocket(url);
  const waiting = new Map();
  const followers = new Map();
  let nextId = 1;
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(new Error("Uriel's server did not answer"));
  });
  socket.onmessage = ({ data }) => {
    const frame = JSON.parse(data);
    if (frame.t === "res" || frame.t === "err") {
      const call = waiting.get(frame.id);
      waiting.delete(frame.id);
      if (frame.t === "res") call?.resolve(frame.result);
      else {
        call?.reject(new Error(frame.error.message));
        followers.get(frame.id)?.onError?.(new Error(frame.error.message));
      }
    } else if (frame.sub !== undefined) followers.get(frame.sub)?.onFrame(frame);
  };
  const failAll = () => {
    for (const call of waiting.values()) call.reject(new Error("Uriel's server closed"));
    waiting.clear();
  };
  socket.onclose = failAll;

  const send = (frame) => socket.send(JSON.stringify(frame));
  const rpc = (method, params) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      waiting.set(id, { resolve, reject });
      send({ t: "req", id, method, params });
    });
  /** `onFrame` gets the snapshot (`t: "snap"`) and then each event (`t: "ev"`). */
  const follow = (topic, onFrame, onError) => {
    const id = nextId++;
    followers.set(id, { onFrame, onError });
    send({ t: "sub", id, topic, afterSeq: null });
    return () => {
      followers.delete(id);
      if (socket.readyState === WebSocket.OPEN) send({ t: "unsub", id });
    };
  };
  return { rpc, follow, close: () => socket.close() };
}

/** Everything one thread did, oldest page last. */
export async function itemsOfThread(uriel, threadId) {
  const snapshot = await new Promise((resolve, reject) => {
    const stop = uriel.follow(
      { kind: "thread", threadId },
      (frame) => {
        if (frame.t !== "snap") return;
        stop();
        resolve(frame.data);
      },
      reject,
    );
  });
  const items = snapshot.items.map(({ item }) => item);
  let { runs, hasOlder } = snapshot;
  while (hasOlder && runs.length > 0) {
    const beforeOrdinal = Math.min(...runs.map((run) => run.ordinal));
    const page = await uriel.rpc("threads.history", {
      threadId,
      beforeOrdinal,
      maxRuns: HISTORY_PAGE,
    });
    items.push(...page.items.map(({ item }) => item));
    ({ runs, hasOlder } = page);
  }
  return items;
}
