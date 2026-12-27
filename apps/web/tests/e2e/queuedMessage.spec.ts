import { expect, test } from "@playwright/test";

import { addProject, createGitRepo, createReplayThread, openApp } from "./support";

test("a waiting message says so, and says that it was not sent once the thread is stopped", async ({
  page,
}, info) => {
  await openApp(page);
  await addProject(page, createGitRepo(info), "Queue workspace");
  await createReplayThread(page, "Queue thread", false, "Queue workspace");
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  await message.fill("show me everything");
  await page.getByRole("button", { name: "Send message" }).click();
  await page.getByRole("button", { name: "Allow once" }).first().waitFor();

  await message.fill("and then the changelog");
  await page.getByRole("button", { name: /^(Send|Queue) message$/ }).click();
  const waiting = page.getByRole("region", { name: "Queued turn" });
  await expect(waiting.getByText("and then the changelog")).toBeVisible();
  await expect(waiting.getByText("Queued", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: /^Stop the (running turn|waiting agent)$/ }).click();
  await expect(page.getByText("Not sent: the thread was stopped first.")).toBeVisible();
  await expect(waiting).toHaveCount(0);
});
