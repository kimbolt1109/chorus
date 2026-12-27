import { expect, test, type Page } from "@playwright/test";

import { addProject, createGitRepo, createReplayThread, openApp } from "./support";

/** A text field that another part of the page takes away while the owner is typing into it. */
const field = {
  open: (page: Page) =>
    page.evaluate(() => {
      const box = document.createElement("textarea");
      box.id = "vanishing";
      document.querySelector(".thread__head")?.append(box);
      box.focus();
    }),
  vanish: (page: Page) => page.evaluate(() => document.getElementById("vanishing")?.remove()),
};

test("the rest of a word answers no approval when its text field has gone", async ({
  page,
}, info) => {
  await openApp(page);
  await addProject(page, createGitRepo(info), "Typing workspace");
  await createReplayThread(page, "Typing thread", false, "Typing workspace");
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("show me everything");
  await page.getByRole("button", { name: "Send message" }).click();
  const transcript = page.getByRole("log", { name: "Conversation transcript" });
  const allowed = transcript.getByText("Allowed", { exact: true });
  await page.getByRole("button", { name: "Allow once" }).first().waitFor();
  // The keys of an approval that has just appeared do nothing yet.
  await page.waitForTimeout(700);

  await field.open(page);
  await page.keyboard.type("ma", { delay: 60 });
  await field.vanish(page);
  await page.keyboard.type("ybe any day", { delay: 60 });
  await page.waitForTimeout(500);
  await expect(allowed).toHaveCount(0);
  await expect(transcript.getByText("Denied", { exact: true })).toHaveCount(0);

  // After a pause the same key is a decision again.
  await page.waitForTimeout(2_000);
  await page.keyboard.press("y");
  await expect(allowed).toHaveCount(1);
});
