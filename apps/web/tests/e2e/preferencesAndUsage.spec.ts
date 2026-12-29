import { expect, test } from "@playwright/test";

import {
  addProject,
  createGitRepo,
  createReplayThread,
  openApp,
  updatePreferencesPatch,
} from "./support";

test.afterEach(async ({ page }) => {
  if (page.isClosed()) return;
  const url = page.url();
  if (!url.startsWith("http://") && !url.startsWith("https://")) return;
  await updatePreferencesPatch(page, {
    keybindings: {},
    toolDisplay: "all",
    colorblindDiff: false,
  });
});

test("rebinds Open Usage, keeps it across a reload, and navigates with the new chord", async ({
  page,
}) => {
  const state = await openApp(page);
  await page.goto(`${state.baseURL}/settings/keybindings`);
  await expect(page.getByRole("heading", { name: "Keybindings" })).toBeVisible();

  const row = page.getByRole("row", { name: /Open usage/ });
  await expect(row.locator("kbd").last()).toHaveText("U");

  await row.getByRole("button", { name: "Record shortcut for Open usage" }).click();
  await expect(
    page.getByRole("button", { name: "Record shortcut for Open usage" }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Control+Shift+U");
  await expect(row).toContainText("Shift");

  await page.reload();
  await expect(page.getByRole("heading", { name: "Keybindings" })).toBeVisible();
  await expect(row).toContainText("Shift");

  // The saved preference is read after reload; retry the chord until it registers.
  await expect(async () => {
    await page.keyboard.press("Control+Shift+U");
    await expect(page).toHaveURL(/\/usage$/, { timeout: 1_000 });
  }).toPass({ timeout: 10_000 });
  await expect(page.locator(".usage-page").getByRole("heading", { name: "Usage" })).toBeVisible();
});

test("drives the usage page from the keyboard and returns with Escape", async ({ page }) => {
  const state = await openApp(page);
  await page.goto(`${state.baseURL}/usage`);
  await expect(page.locator(".usage-page").getByRole("heading", { name: "Usage" })).toBeVisible();
  const period = page.getByRole("group", { name: "Period" });
  await expect(period.getByRole("button", { name: "7 days" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  await page.keyboard.press("Control+Shift+3");
  await expect(period.getByRole("button", { name: "30 days" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(period.getByRole("button", { name: "7 days" })).toHaveAttribute(
    "aria-pressed",
    "false",
  );

  await page.keyboard.press("Control+Shift+1");
  await expect(period.getByRole("button", { name: "Today" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByRole("button", { name: /^(Rescan|Scanning…)$/ })).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("heading", { name: /^(Start a new thread|What do you want done\?)$/ }),
  ).toBeVisible();
});

test("finds text in a thread and reclaims space from maintenance", async ({ page }, info) => {
  const repo = createGitRepo(info);
  const state = await openApp(page);
  await addProject(page, repo, "Maintenance workspace");
  await createReplayThread(page, "Findable thread", false, "Maintenance workspace");

  await page.getByRole("textbox", { name: "Message", exact: true }).fill("ledger export review");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText(/Replay echo\. You wrote:/).first()).toBeVisible();
  await expect(
    page.getByRole("region", { name: "You" }).filter({ hasText: "ledger export review" }),
  ).toBeVisible();

  await page.keyboard.press("Control+F");
  const find = page.getByRole("search", { name: "Find in thread" });
  await expect(find).toBeVisible();
  await find.getByRole("textbox", { name: "Find in thread" }).fill("ledger");
  await expect(find.getByText(/\d+ of \d+/)).toBeVisible();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await expect(find).toHaveCount(0);

  await page.goto(`${state.baseURL}/settings/maintenance`);
  const diagnostics = page.getByRole("group", { name: "Diagnostics" });
  await expect(diagnostics).toContainText("Database");
  await expect(diagnostics).toContainText("Uptime");

  await page.getByRole("button", { name: "Dry run" }).click();
  const notices = page.getByRole("region", { name: "Notifications" });
  await expect(notices.getByText("Dry run complete")).toBeVisible();

  await page.getByRole("button", { name: "Reclaim space" }).click();
  const confirm = page.getByRole("dialog", { name: "Reclaim space" });
  await expect(confirm).toContainText("This cannot be undone.");
  await expect(notices.getByText("Space reclaimed")).toHaveCount(0);
  await confirm.getByRole("button", { name: "Delete and reclaim" }).click();
  await expect(notices.getByText("Space reclaimed")).toBeVisible();
});

test("hides tool rows from Preferences and applies the colorblind diff palette", async ({
  page,
}, info) => {
  const repo = createGitRepo(info);
  const state = await openApp(page);
  await addProject(page, repo, "Accessibility workspace");
  await createReplayThread(page, "Accessible thread", false, "Accessibility workspace");

  await page.getByRole("textbox", { name: "Message", exact: true }).fill("show me everything");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText("Here is one of every step type:")).toBeVisible();
  const transcript = page.getByRole("log", { name: "Conversation transcript" });
  for (const approved of [1, 2, 3]) {
    await page.getByRole("button", { name: "Allow once" }).first().click();
    await expect(transcript.getByText("Allowed", { exact: true })).toHaveCount(approved);
  }
  await expect(page.getByRole("heading", { name: "Where should the demo go?" })).toBeVisible({
    timeout: 20_000,
  });
  await page.getByRole("radio", { name: "docs" }).check();
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByText("Done. Every step type has run.")).toBeVisible();
  await expect(page.locator(".editcard")).toHaveCount(1);
  await expect(page.locator(".cmdcard")).toHaveCount(2);

  await page.goto(`${state.baseURL}/settings/preferences`);
  const toolDisplay = page.getByLabel("Tool-call display");
  await page.getByRole("switch", { name: /Colorblind diff palette/ }).click();
  await expect(page.locator("html")).toHaveAttribute("data-colorblind-diff", "true");
  await expect(page.getByRole("switch", { name: /Colorblind diff palette/ })).toHaveAttribute(
    "aria-checked",
    "true",
  );

  await toolDisplay.selectOption("hide_all");
  await expect(toolDisplay).toHaveValue("hide_all");

  await page.goBack();
  await expect(page.getByText("Here is one of every step type:")).toBeVisible();
  await expect(page.locator(".editcard")).toHaveCount(0);
  await expect(page.locator(".cmdcard")).toHaveCount(0);
  await expect(page.getByText("Search the workspace for TODO markers")).toHaveCount(0);
});
