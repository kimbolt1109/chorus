import { expect, test, type Page } from "@playwright/test";

import { readE2EState } from "./support";

/** How far the message box and its send button stick out of the screen, and what else must fit. */
async function measure(page: Page) {
  return page.evaluate(() => {
    const rect = (selector: string) => {
      const element = document.querySelector(selector);
      if (element === null) throw new Error(`${selector} is not on the page`);
      return element.getBoundingClientRect();
    };
    const text = rect(".composer__text");
    const send = rect(".composer__bar .btn--primary");
    const above = Math.max(rect(".topbar").bottom, rect(".thread__head").bottom);
    return {
      textAboveScreen: Math.max(0, above - text.top),
      sendBelowScreen: Math.max(0, send.bottom - window.innerHeight),
      sendOutside: Math.max(0, send.right - window.innerWidth, -send.left),
      typingRoom: Math.round(text.height),
      requestRoom: rect(".thread__requests").height,
    };
  });
}

for (const [width, height] of [
  [360, 560],
  [360, 740],
  [390, 664],
  [390, 844],
  // A phone held sideways, also with the browser's own bars.
  [640, 320],
  [740, 360],
  [844, 390],
  [932, 430],
  [1280, 500],
  [1280, 800],
] as const) {
  test(`keeps the message box and its send button on a ${width}x${height} screen`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.goto(`${readE2EState().baseURL}/t/backpressure?demo`);
    const message = page.getByLabel("Message", { exact: true });
    const states: [string, () => Promise<void>][] = [
      ["an approval", () => expect(page.getByRole("button", { name: "Deny" })).toBeAttached()],
      ["a notice too", () => page.getByRole("button", { name: "Light thread" }).click()],
      ["a long message too", () => message.fill("One more line\n".repeat(20))],
    ];
    await message.waitFor();
    for (const [state, enter] of states) {
      await enter();
      const { typingRoom, requestRoom, ...outside } = await measure(page);
      expect(outside, state).toEqual({ textAboveScreen: 0, sendBelowScreen: 0, sendOutside: 0 });
      expect(typingRoom, state).toBeGreaterThanOrEqual(48);
      expect(requestRoom, state).toBeGreaterThanOrEqual(56);
    }

    const deny = page.getByRole("button", { name: "Deny" });
    await deny.scrollIntoViewIfNeeded();
    await expect(deny).toBeInViewport({ ratio: 1 });

    await page.getByRole("button", { name: "Send later" }).click();
    const later = page.getByRole("dialog", { name: "Send later" });
    await expect(later).toBeInViewport({ ratio: 1 });
  });
}
