import { expect, test } from "@playwright/test";

import { addProject, createGitRepo, openApp } from "./support";

test("runs a workflow with a required reason and persists a scheduled task", async ({
  page,
}, info) => {
  const repoPath = createGitRepo(info);
  await openApp(page);
  await addProject(page, repoPath, "Automation workspace");

  await page.getByRole("link", { name: "Workflows" }).click();
  await expect(
    page.locator(".automation").getByRole("heading", { name: "Workflows", level: 1 }),
  ).toBeVisible();
  await page.getByRole("tab", { name: /Workflows/ }).click();

  await page.getByRole("button", { name: "New workflow" }).first().click();
  const editor = page.getByRole("dialog", { name: "New workflow" });
  await editor.getByLabel("Name").fill("Release check");
  await editor
    .getByLabel("Project", { exact: true })
    .selectOption({ label: "Automation workspace" });

  const approval = editor.getByRole("group", { name: /step-1/ });
  await approval.getByLabel("Kind").selectOption("approval");
  await approval.getByLabel("Title").fill("Approve the release");
  await approval.getByLabel("Prompt").fill("Approve the release notes before they are written.");
  await approval.getByRole("switch", { name: "Require a written reason" }).click();

  await editor.getByRole("button", { name: "Add step" }).click();
  const agent = editor.getByRole("group", { name: /step-2/ });
  await agent.getByLabel("Kind").selectOption("agent");
  await agent.getByLabel("Title").fill("Write the notes");
  await agent.getByLabel("Provider").selectOption({ label: "Replay (dev)" });
  await agent.getByLabel("Model").fill("replay-fast");
  await agent.getByLabel("Prompt").fill("Write the release notes for this change.");
  await editor.getByRole("button", { name: "Save workflow" }).click();
  await expect(editor).toHaveCount(0);

  const card = page.locator(".automation-card", { hasText: "Release check" }).first();
  await expect(card).toBeVisible();
  await card.getByRole("button", { name: "Run now" }).click();

  await page.getByRole("tab", { name: /Needs you/ }).click();
  await expect(page.getByRole("tab", { name: /Needs you/ })).toContainText("1");
  await expect(page.getByRole("heading", { name: "Approve the release" })).toBeVisible();
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await page
    .getByRole("textbox", { name: /^Reason for Approve the release$/ })
    .fill("The release notes look right.");
  await page.getByRole("button", { name: "Submit answer" }).click();

  await page.getByRole("tab", { name: /Workflows/ }).click();
  const run = page.locator(".automation-card--run", { hasText: "Release check" }).first();
  await expect(run.getByText("completed", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(run.getByRole("link", { name: "Open thread" })).toBeVisible();

  await page.getByRole("tab", { name: /Scheduled tasks/ }).click();
  await page.getByRole("button", { name: "New scheduled task" }).first().click();
  const schedule = page.getByRole("dialog", { name: "New scheduled task" });
  await schedule.getByLabel("Name").fill("Daily brief");
  await schedule
    .getByLabel("Project", { exact: true })
    .selectOption({ label: "Automation workspace" });
  await schedule.getByLabel("Prompt").fill("Summarize what changed in the workspace.");
  await schedule.getByLabel("Provider").selectOption({ label: "Replay (dev)" });
  await schedule.getByLabel("Model").fill("replay-fast");
  await schedule.getByLabel("Every (minutes)").fill("60");
  await schedule.getByRole("button", { name: "Save scheduled task" }).click();
  await expect(schedule).toHaveCount(0);

  const scheduleCard = page.locator(".automation-card", { hasText: "Daily brief" }).first();
  await expect(scheduleCard).toBeVisible();
  await scheduleCard.getByRole("button", { name: "Run now" }).click();
  await scheduleCard.getByRole("button", { name: "Deliveries" }).click();
  const deliveries = scheduleCard.locator(".automation-table");
  await expect(deliveries.getByText("manual", { exact: true })).toBeVisible();

  await page.reload();
  await page.getByRole("link", { name: "Workflows" }).click();
  await page.getByRole("tab", { name: /Scheduled tasks/ }).click();
  const persisted = page.locator(".automation-card", { hasText: "Daily brief" }).first();
  await expect(persisted).toBeVisible();
  await persisted.getByRole("button", { name: "Deliveries" }).click();
  await expect(
    persisted.locator(".automation-table").getByText("manual", { exact: true }),
  ).toBeVisible();
});
