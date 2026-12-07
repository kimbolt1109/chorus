import { expect, test, type Page } from "@playwright/test";

import {
  addProject,
  createGitRepo,
  createReplayThread,
  createScratchThread,
  openApp,
} from "./support";

function currentThreadId(page: Page): string {
  const segment = new URL(page.url()).pathname.split("/").at(-1);
  if (!segment) throw new Error("The thread URL has no id");
  return segment;
}

test("keeps a scratch thread through promotion, reload, and its new project", async ({ page }) => {
  await openApp(page);
  await createScratchThread(page, "Scratch memo");
  const threadId = currentThreadId(page);

  await expect(page.getByRole("link", { name: /Scratch memo/ })).toBeVisible();

  const composer = page.getByRole("textbox", { name: "Message", exact: true });
  await composer.fill("hello from the browser");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText(/Replay echo\. You wrote:/)).toBeVisible();

  await page.getByRole("button", { name: "Turn into project" }).click();
  const dialog = page.getByRole("dialog", { name: "Turn into project" });
  await dialog.getByLabel("Project name").fill("Scratch workspace");
  await expect(dialog.getByRole("switch", { name: /Initialize Git repository/ })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await dialog.getByRole("button", { name: "Turn into project" }).click();
  await dialog.waitFor({ state: "detached" });

  await page.reload();
  await expect(page.getByRole("log", { name: "Conversation transcript" })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe("/t/" + threadId);
  await expect(page.getByText(/Replay echo\. You wrote:/)).toBeVisible();
  await expect(page.getByRole("button", { name: /Scratch workspace/ })).toBeVisible();
});

test("settles with a five-second undo, then snoozes across a reload and wakes", async ({
  page,
}) => {
  await openApp(page);
  await createScratchThread(page, "Lifecycle memo");

  await page.getByRole("button", { name: "Thread actions" }).click();
  await page.getByRole("menuitem", { name: /^Settle$/ }).click();
  await expect(page.getByRole("button", { name: /^Settled/ })).toBeVisible();

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("button", { name: /^Settled/ })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Lifecycle memo/ })).toBeVisible();

  await page.getByRole("button", { name: "Thread actions" }).click();
  await page.getByRole("menuitem", { name: /^Snooze/ }).click();
  const snooze = page.getByRole("dialog", { name: "Snooze thread" });
  await snooze.getByRole("button", { name: "1 hour" }).click();
  await snooze.waitFor({ state: "detached" });

  await page.reload();
  await expect(page.getByRole("button", { name: /^Snoozed/ })).toBeVisible();
  const row = page.locator(".nav-item-row", { hasText: "Lifecycle memo" });
  await expect(row.getByText(/^Until \d\d:\d\d$/)).toBeVisible();

  await row.getByRole("button", { name: "Wake" }).click();
  await expect(page.getByRole("button", { name: /^Snoozed/ })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Lifecycle memo/ })).toBeVisible();
});

test("moves an idle thread to a second project and keeps it there after a reload", async ({
  page,
}, info) => {
  const first = createGitRepo(info);
  const second = createGitRepo(info);
  await openApp(page);
  await addProject(page, first, "First workspace");
  await addProject(page, second, "Second workspace");
  await createReplayThread(page, "Movable thread", false, "First workspace");
  const threadId = currentThreadId(page);

  await page.getByRole("button", { name: "Thread actions" }).click();
  await page.getByRole("menuitem", { name: /^Move to project/ }).click();
  const dialog = page.getByRole("dialog", { name: "Move thread" });
  await dialog.getByLabel("Target project").selectOption({ label: "Second workspace" });
  await dialog.getByRole("button", { name: "Move thread" }).click();
  await dialog.waitFor({ state: "detached" });

  await page.reload();
  expect(new URL(page.url()).pathname).toBe("/t/" + threadId);
  const secondGroup = page.locator(".project-group", { hasText: "Second workspace" });
  const secondToggle = secondGroup.getByRole("button", { name: /Second workspace/ });
  if ((await secondToggle.getAttribute("aria-expanded")) !== "true") {
    await secondToggle.click();
  }
  await expect(secondGroup.getByRole("link", { name: /Movable thread/ })).toBeVisible();
  await expect(
    page
      .locator(".project-group", { hasText: "First workspace" })
      .getByRole("link", { name: /Movable thread/ }),
  ).toHaveCount(0);
});
