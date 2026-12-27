import type { Run, ThreadEvent, ThreadSnapshot, TurnItem } from "@chorus/core";
import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";

import { createScratchThread, openApp } from "./support";

const LONG_TARGET = "src/" + "a-very-long-folder-name/".repeat(12) + "file.ts";
const NEWEST = 30;
const WINDOW_START = 21;

interface Frame {
  t: string;
  id?: number;
  sub?: number;
  method?: string;
  params?: { beforeOrdinal?: number };
  topic?: { kind: string };
  data?: unknown;
}

const words = (count: number) => "a few plain words of an answer ".repeat(count);

function turn(threadId: string, ordinal: number, status: Run["status"] = "completed"): Run {
  return {
    id: `run-${ordinal}`,
    threadId,
    ordinal,
    status,
    input: { text: `question ${ordinal}.`, attachments: [] },
    model: { model: "replay-fast" },
    mode: "ask",
    checkpointRef: null,
    failure: null,
    tokens: null,
    queuedAt: "2026-12-06T10:00:00.000Z",
    startedAt: "2026-12-06T10:00:01.000Z",
    endedAt: status === "running" ? null : "2026-12-06T10:00:09.000Z",
  };
}

/** A long answer and rows with long results, so no turn is as high as the page first guesses. */
function steps(ordinal: number): TurnItem[] {
  const read = (id: string, title: string, parentItemId?: string): TurnItem => ({
    id: `${ordinal}-${id}`,
    type: "tool_call",
    status: "completed",
    toolName: "Read",
    kind: "read",
    title,
    parentItemId,
    resultPreview: words(60),
  });
  return [
    {
      id: `${ordinal}-answer`,
      type: "assistant_message",
      status: "completed",
      text: Array.from({ length: 4 + (ordinal % 5) * 3 }, () => words(12)).join("\n\n"),
      streaming: false,
    },
    {
      id: `${ordinal}-helper`,
      type: "subagent",
      status: "running",
      name: "explorer",
      description: "Look around",
    },
    read("nested", LONG_TARGET, `${ordinal}-helper`),
    ...Array.from({ length: 8 }, (_, index) => read(`row${index}`, `src/file${index}.ts`)),
  ];
}

function part(threadId: string, from: number, to: number) {
  const ordinals = Array.from({ length: to - from + 1 }, (_, index) => from + index);
  return {
    runs: ordinals.map((ordinal) => turn(threadId, ordinal)),
    items: ordinals.flatMap((ordinal) =>
      steps(ordinal).map((item) => ({ runId: `run-${ordinal}`, item })),
    ),
    requests: [],
    hasOlder: from > 1,
  };
}

/**
 * Opens a new scratch thread that shows turns 21 to 30 of a made-up conversation. The page talks to
 * the real server, but the turns, their history and the answer to a send come from here.
 */
async function openLongThread(page: Page) {
  const asked: string[] = [];
  let socket: WebSocketRoute | undefined;
  let sub: number | undefined;
  let thread: ThreadSnapshot["thread"] | undefined;
  let seq = 1_000_000;
  await page.routeWebSocket(/\/ws(\?|$)/, (route) => {
    const server = route.connectToServer();
    socket = route;
    route.onMessage((message) => {
      const frame = JSON.parse(String(message)) as Frame;
      if (frame.t === "sub" && frame.topic?.kind === "thread") sub = frame.id;
      if (frame.t === "req") asked.push(frame.method ?? "");
      const answer =
        frame.method === "threads.history"
          ? part(thread!.id, 1, (frame.params?.beforeOrdinal ?? 1) - 1)
          : frame.method === "threads.send"
            ? { runId: "run-sent" }
            : undefined;
      if (answer === undefined) server.send(message);
      else route.send(JSON.stringify({ t: "res", id: frame.id, ok: true, result: answer }));
    });
    server.onMessage((message) => {
      const frame = JSON.parse(String(message)) as Frame;
      if (frame.t !== "snap" || frame.sub !== sub) return route.send(message);
      thread = (frame.data as ThreadSnapshot).thread;
      const data = { thread, ...part(thread.id, WINDOW_START, NEWEST) };
      route.send(JSON.stringify({ ...frame, data }));
    });
  });
  await openApp(page);
  await createScratchThread(page, "Long thread");
  await expect(page.getByText(`question ${NEWEST}.`)).toBeAttached();
  await expect.poll(() => distanceFromEnd(page)).toBeLessThan(2);
  return {
    asked,
    thread: () => thread!,
    emit(event: ThreadEvent) {
      seq += 1;
      socket!.send(JSON.stringify({ t: "ev", sub, seq, event }));
    },
  };
}

const transcript = (page: Page) => page.getByRole("log", { name: "Conversation transcript" });

function distanceFromEnd(page: Page): Promise<number> {
  return transcript(page).evaluate((log) => log.scrollHeight - log.scrollTop - log.clientHeight);
}

/** Two frames and a little more: long enough for late layout, scroll events and what they start. */
const settle = (page: Page) => page.waitForTimeout(300);

const topOf = async (page: Page, text: string) =>
  (await page.getByText(text, { exact: true }).boundingBox())!.y;

test("lays out only the turns near the screen and opens at the newest message", async ({
  page,
}) => {
  await openLongThread(page);
  const drawn = await page
    .locator(".run")
    .evaluateAll((runs) =>
      runs.map((run) => run.firstElementChild!.checkVisibility({ contentVisibilityAuto: true })),
    );
  expect(drawn).toHaveLength(NEWEST - WINDOW_START + 1);
  expect(drawn.at(0)).toBe(false);
  expect(drawn.at(-1)).toBe(true);
});

test("keeps the reading position when earlier messages are loaded, and finds text in skipped turns", async ({
  page,
}) => {
  await openLongThread(page);
  await transcript(page).evaluate((log) => (log.scrollTop = 0));
  await settle(page);
  const before = await topOf(page, `question ${WINDOW_START}.`);
  await page.getByRole("button", { name: "Load earlier messages" }).click();
  await expect(page.locator(".run")).toHaveCount(NEWEST);
  await settle(page);
  expect(Math.abs((await topOf(page, `question ${WINDOW_START}.`)) - before)).toBeLessThan(3);

  await page.keyboard.press("Control+f");
  await page.getByRole("textbox", { name: "Find in thread" }).fill("question 3.");
  const match = page.locator("[data-find-current]");
  await expect(match).toHaveText("question 3.");
  await expect(match).toBeInViewport();
});

test("keeps a row in place when it is opened at the bottom, also while a reply grows", async ({
  page,
}) => {
  const rig = await openLongThread(page);
  const open = async (target: string) => {
    const row = page.locator(".run").last().getByText(target, { exact: true });
    const before = (await row.boundingBox())!.y;
    await row.click();
    await settle(page);
    expect(await distanceFromEnd(page)).toBeGreaterThan(100);
    return async () => Math.abs((await row.boundingBox())!.y - before);
  };
  expect(await (await open("src/file7.ts"))()).toBeLessThan(3);

  await page.getByRole("button", { name: "Jump to latest" }).click();
  await expect.poll(() => distanceFromEnd(page)).toBeLessThan(2);
  const run = turn(rig.thread().id, NEWEST + 1, "running");
  const write = (length: number) =>
    rig.emit({
      type: "item.upserted",
      runId: run.id,
      item: {
        id: "live",
        type: "assistant_message",
        status: "running",
        text: words(length),
        streaming: true,
      },
    });
  rig.emit({ type: "thread.upserted", thread: { ...rig.thread(), status: "running" } });
  rig.emit({ type: "run.upserted", run });
  rig.emit({ type: "item.upserted", runId: run.id, item: steps(NEWEST + 1).at(-1)! });
  write(10);
  await settle(page);
  expect(await distanceFromEnd(page)).toBeLessThan(2);

  const moved = await open("src/file7.ts");
  write(60);
  await settle(page);
  expect(await moved()).toBeLessThan(3);
});

test("shortens a long target instead of letting it run out of its row", async ({ page }) => {
  await openLongThread(page);
  const row = page.locator(".run").last().getByText(LONG_TARGET);
  await row.scrollIntoViewIfNeeded();
  const [target, column] = [
    (await row.boundingBox())!,
    (await page.locator(".thread__col").boundingBox())!,
  ];
  expect(target.x + target.width).toBeLessThanOrEqual(column.x + column.width);
});

test("answers no request with a message typed right after another was sent", async ({ page }) => {
  const rig = await openLongThread(page);
  const run = turn(rig.thread().id, NEWEST + 1, "running");
  rig.emit({ type: "thread.upserted", thread: { ...rig.thread(), status: "running" } });
  rig.emit({ type: "run.upserted", run });
  rig.emit({
    type: "request.upserted",
    request: {
      threadId: run.threadId,
      runId: run.id,
      status: "open",
      decision: null,
      resolvedAt: null,
      request: {
        kind: "approval",
        id: "approval-1",
        subject: "command",
        title: "Run tests",
        detail: "pnpm test",
        openedAt: "2026-12-06T10:00:05.000Z",
        options: [
          { id: "yes", label: "Allow once", kind: "allow_once" },
          { id: "always", label: "Always allow", kind: "allow_always" },
          { id: "no", label: "Deny", kind: "reject_once" },
        ],
      },
    },
  });
  await page.getByRole("button", { name: "Allow once" }).waitFor();
  await page.waitForTimeout(700);

  const composer = page.getByRole("textbox", { name: "Message", exact: true });
  await composer.click();
  await page.keyboard.type("first message");
  await page.keyboard.press("Enter");
  await expect.poll(() => rig.asked).toContain("threads.send");
  await settle(page);
  await page.keyboard.type("also run the tests, yes");

  await expect(composer).toHaveValue("also run the tests, yes");
  expect(rig.asked).not.toContain("threads.respond");
});
