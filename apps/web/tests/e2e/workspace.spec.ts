import { expect, test } from "@playwright/test";

import {
  addProject,
  configureReplayTeamDefaults,
  createGitRepo,
  createReplayThread,
  freeLoopbackPort,
  openApp,
  pickReplayModel,
  proposeTeamPlan,
} from "./support";

test("thread replay covers send, approval, question, and a real git diff", async ({
  page,
}, info) => {
  const repoPath = createGitRepo(info);
  await openApp(page);
  await addProject(page, repoPath, "Replay workspace");
  await createReplayThread(page, "Replay smoke thread", false, "Replay workspace");

  const composer = page.getByRole("textbox", { name: "Message", exact: true });
  await composer.fill("hello from the browser");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText(/Replay echo\. You wrote:/)).toBeVisible();

  await composer.fill("show me everything");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText("Here is one of every step type:")).toBeVisible();

  const question = page.getByRole("heading", { name: "Where should the demo go?" });
  const transcript = page.getByRole("log", { name: "Conversation transcript" });
  for (const approved of [1, 2, 3]) {
    await page.getByRole("button", { name: "Allow once" }).click();
    await expect(transcript.getByText("Allowed", { exact: true })).toHaveCount(approved);
  }
  await expect(question).toBeVisible({ timeout: 20_000 });
  await page.getByRole("radio", { name: "docs" }).check();
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByText("Done. Every step type has run.")).toBeVisible();

  await page.getByRole("button", { name: "Right panel" }).click();
  await page.getByRole("tab", { name: "Diff" }).click();
  await expect(page.getByRole("button", { name: /replay-demo\.md/ })).toBeVisible();

  await page.getByRole("tab", { name: "Terminal" }).click();
  await page.getByRole("button", { name: "Open terminal" }).click();
  const terminal = page.getByLabel("Interactive terminal", { exact: true });
  const keys = terminal.locator(".xterm-helper-textarea");
  const shellCommand =
    process.platform === "win32"
      ? 'Write-Output ("chorus-pty-" + "ready")'
      : 'echo chorus-pty-"ready"';
  await keys.pressSequentially(shellCommand);
  await keys.press("Enter");
  await expect(terminal.locator(".xterm-rows")).toContainText("chorus-pty-ready");
});

test("opens a new conversation in an existing worktree", async ({ page }, info) => {
  const repoPath = createGitRepo(info);
  await openApp(page);
  await addProject(page, repoPath, "Shared worktree workspace");
  await createReplayThread(page, "Original worktree", true, "Shared worktree workspace");
  const originalUrl = page.url();
  const branch = await page.locator(".topbar__branch").innerText();
  expect(branch).toMatch(/^chorus\/thread\//);

  await page.getByRole("button", { name: "Thread actions" }).click();
  await page.getByRole("menuitem", { name: "New thread in this worktree" }).click();
  const dialog = page.getByRole("dialog", { name: "New thread" });
  await expect(dialog.getByLabel("Shared worktree")).toHaveValue(branch);
  await pickReplayModel(page, dialog);
  await dialog.getByLabel("Title").fill("Same worktree, new conversation");
  await dialog.getByRole("button", { name: "Create thread" }).click();
  await expect(
    page
      .getByRole("region", { name: "Thread", exact: true })
      .getByRole("heading", { name: "Same worktree, new conversation", level: 1 }),
  ).toBeVisible();
  await expect(page).not.toHaveURL(originalUrl);
});

test("connects a phone through phone access and ends its open session on revocation", async ({
  page,
  browser,
}) => {
  const { baseURL } = await openApp(page);
  await page.goto(`${baseURL}/settings/remote`);

  // Phone access listens on this computer only, on a free port, so the test opens nothing to
  // the network and never meets the Windows firewall.
  const phonePort = await freeLoopbackPort();
  const phoneOrigin = `http://127.0.0.1:${phonePort}`;
  await page.getByRole("button", { name: "Advanced" }).click();
  const host = page.getByLabel("Host", { exact: true });
  const port = page.getByLabel("Port", { exact: true });
  await host.fill("127.0.0.1");
  await port.fill(String(phonePort));
  await port.press("Tab");
  await expect(port).toHaveValue(String(phonePort));
  await expect(host).toHaveValue("127.0.0.1");
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();

  const pairing = page.getByRole("group", { name: "Pair a device" });
  await pairing.getByRole("button", { name: "Connect a phone" }).click();
  await expect(
    pairing.getByRole("img", { name: "Pairing link for your phone, as a QR code" }),
  ).toBeVisible();
  const displayCode = pairing.locator(".pair-offer__code");
  await expect(displayCode).toHaveText(/^[A-Z2-9]{3}-[A-Z2-9]{3}$/);
  const code = await displayCode.innerText();
  const pairUrl = await pairing.getByRole("link").getAttribute("href");
  if (!pairUrl) throw new Error("Uriel did not return a pairing URL");
  expect(pairUrl).toBe(`${phoneOrigin}/pair?code=${code}`);

  const mobile = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  try {
    const phone = await mobile.newPage();
    await phone.goto(pairUrl);
    await expect(phone.getByLabel("Pairing code", { exact: true })).toHaveValue(
      code.replace("-", ""),
    );
    await expect(phone.getByText("Reopen Uriel from its launcher")).toHaveCount(0);
    await phone.getByLabel("Device name", { exact: true }).fill("Replay phone");
    await phone.getByRole("button", { name: "Pair device" }).click();
    await expect(phone.getByText("Device paired", { exact: true })).toBeVisible();
    await phone.reload();
    await expect(phone).toHaveURL(`${phoneOrigin}/`);

    await page.reload();
    await expect(page.getByText("Replay phone", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Revoke", exact: true }).click();
    await page
      .getByRole("dialog", { name: "Revoke Replay phone?" })
      .getByRole("button", { name: "Revoke device" })
      .click();
    await expect(phone.getByRole("link", { name: "Pair this device" })).toBeVisible();

    await pairing.getByRole("button", { name: "Turn off phone access" }).click();
    await expect(pairing.getByRole("button", { name: "Connect a phone" })).toBeVisible();
  } finally {
    await mobile.close();
  }
});

test("caches the app entry on first load for offline use", async ({ page, context }) => {
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
  await openApp(page);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  const cached = await page.evaluate(async () => {
    const entry = document.querySelector<HTMLScriptElement>('script[type="module"][src]');
    const css = document.querySelector<HTMLLinkElement>('link[rel="stylesheet"][href]');
    return Boolean(
      entry && css && (await caches.match(entry.src)) && (await caches.match(css.href)),
    );
  });
  expect(cached).toBe(true);

  await context.setOffline(true);
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByRole("main", { name: "Uriel" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Uriel home" })).toBeVisible();
});

test("an unreviewed Replay rehearsal reaches both approval gates", async ({ page }, info) => {
  const repoPath = createGitRepo(info);
  await openApp(page);
  await addProject(page, repoPath, "Replay team workspace");
  await configureReplayTeamDefaults(page, 0);
  const planGate = await proposeTeamPlan(
    page,
    "Replay team workspace",
    "Write and verify a small outline",
    0,
  );
  await expect(planGate).toBeVisible({ timeout: 45_000 });
  await expect(
    planGate.getByText("Replay plan for: Write and verify a small outline"),
  ).toBeVisible();
  await planGate.getByRole("button", { name: "Approve plan" }).click();

  for (const task of ["Outline the change", "Verify the outline"]) {
    await page.getByRole("link", { name: new RegExp(`Worker: ${task}.*Needs approval`) }).click();
    await page.getByRole("button", { name: "Allow once" }).click();
  }
  await page
    .getByRole("link", { name: /Write and verify a small outline/ })
    .last()
    .click();

  const finalGate = page.getByRole("region", { name: "Final approval" });
  await expect(finalGate).toBeVisible({ timeout: 60_000 });
  await finalGate.getByRole("button", { name: "Keep branch" }).click();
  await expect(page.getByRole("main").getByText("Completed", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText(/Integration branch kept/)).toBeVisible();
});

test("escalates when the only reviewer shares the worker's provider", async ({ page }, info) => {
  const repoPath = createGitRepo(info);
  await openApp(page);
  await addProject(page, repoPath, "Review policy workspace");
  await configureReplayTeamDefaults(page, 1);
  const planGate = await proposeTeamPlan(
    page,
    "Review policy workspace",
    "Check the reviewer policy",
    1,
  );
  await planGate.getByRole("button", { name: "Approve plan" }).click();
  await page.getByRole("button", { name: /Outline the change.*Working/ }).click();
  await page
    .getByRole("dialog", { name: "Outline the change" })
    .getByRole("link", { name: "Open agent thread" })
    .click();
  await page.getByRole("button", { name: "Allow once" }).click();
  await page.goBack();
  await expect(
    page.getByText("no read-only reviewer on a different provider", { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("region", { name: "Final approval" })).toHaveCount(0);
});

test("runs a multi-stage pipeline task through plan and final gates", async ({ page }, info) => {
  const repoPath = createGitRepo(info);
  await openApp(page);
  await addProject(page, repoPath, "Pipeline workspace");
  await configureReplayTeamDefaults(page, 0);
  const planGate = await proposeTeamPlan(
    page,
    "Pipeline workspace",
    "Write and verify the staged pipeline deliverable",
    0,
  );

  await expect(planGate).toBeVisible({ timeout: 45_000 });
  await expect(planGate.getByText("pipeline · 2 stages")).toBeVisible();
  await planGate.getByRole("button", { name: "Approve plan" }).click();

  for (const stage of ["Stage 1/2", "Stage 2/2"]) {
    await page.getByRole("link", { name: new RegExp(`${stage}.*Needs approval`) }).click();
    await page.getByRole("button", { name: "Allow once" }).click();
    await page.goBack();
  }

  const finalGate = page.getByRole("region", { name: "Final approval" });
  await expect(finalGate).toBeVisible({ timeout: 90_000 });
  await finalGate.getByRole("button", { name: "Keep branch" }).click();
  await expect(page.getByRole("main").getByText("Completed", { exact: true })).toBeVisible();

  // The task board only renders outside the gates, so the dialog opens on the finished run and
  // still shows the two completed stage threads the shared worktree produced.
  await page
    .getByRole("button", { name: /staged-feature/ })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: "Draft and polish the deliverable" });
  await expect(dialog.getByRole("heading", { name: "Pipeline stages" })).toBeVisible();
  await expect(dialog.getByRole("link", { name: "Open stage thread" })).toHaveCount(2);
  await expect(dialog.getByText("Draft outline", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Polish deliverable", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Done", { exact: true })).toHaveCount(2);
  await dialog.getByRole("button", { name: "Close" }).click();

  await page.reload();
  await expect(page.getByText(/Integration branch kept/)).toBeVisible();
});
