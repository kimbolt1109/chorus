import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import type { Locator, Page, TestInfo } from "@playwright/test";

export interface E2EState {
  baseURL: string;
  repoRoot: string;
}

export function readE2EState(): E2EState {
  const { CHORUS_E2E_ORIGIN: baseURL, CHORUS_E2E_REPOS: repoRoot } = process.env;
  if (!baseURL || !repoRoot) throw new Error("Playwright E2E environment is incomplete");
  return { baseURL, repoRoot };
}

/** A port nothing listens on yet, on this computer only, for the phone listener in a test. */
export function freeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      probe.close(() => (port > 0 ? resolve(port) : reject(new Error("no free port"))));
    });
  });
}

export function createGitRepo(testInfo: TestInfo): string {
  const state = readE2EState();
  const path = join(state.repoRoot, `${testInfo.workerIndex}-${randomBytes(6).toString("hex")}`);
  mkdirSync(path, { recursive: true });
  const git = (args: string[]) =>
    execFileSync("git", args, { cwd: path, stdio: "ignore", windowsHide: true });
  git(["init", "--initial-branch=main"]);
  git(["config", "user.name", "Chorus E2E"]);
  git(["config", "user.email", "chorus-e2e@example.invalid"]);
  writeFileSync(join(path, "README.md"), "# E2E workspace\n");
  git(["add", "README.md"]);
  git(["commit", "-m", "Initial workspace"]);
  return path;
}

export async function openApp(page: Page): Promise<E2EState> {
  const state = readE2EState();
  const token = process.env.CHORUS_E2E_TOKEN;
  if (!token) throw new Error("CHORUS_E2E_TOKEN is missing");
  await page.goto(`${state.baseURL}/#token=${encodeURIComponent(token)}`);
  await sidebarAddProject(page).waitFor({ state: "visible" });
  return state;
}

/** The first-run home screen has its own Add project button, so go through the sidebar's. */
function sidebarAddProject(page: Page) {
  return page
    .getByRole("complementary", { name: "Projects and runs" })
    .getByRole("button", { name: "Add project" });
}

export async function addProject(page: Page, path: string, name: string): Promise<void> {
  await sidebarAddProject(page).click();
  const dialog = page.getByRole("dialog", { name: "Add project" });
  await dialog.getByLabel("Project folder").fill(path);
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByRole("button", { name: "Add project" }).click();
  await dialog.waitFor({ state: "detached" });
}

/** Picks the Replay test tool's model in a dialog's model field, through the model picker. */
export async function pickReplayModel(page: Page, dialog: Locator): Promise<void> {
  await dialog.getByRole("button", { name: /^Model/ }).click();
  await page.getByRole("combobox", { name: "Search models" }).fill("replay-fast");
  await page.keyboard.press("Enter");
  await dialog.getByRole("button", { name: /^Model Replay fast/ }).waitFor();
}

export async function createReplayThread(
  page: Page,
  title: string,
  isolated = false,
  project?: string,
): Promise<void> {
  await page.getByRole("main").getByRole("button", { name: "New thread" }).click();
  const dialog = page.getByRole("dialog", { name: "New thread" });
  if (project !== undefined) {
    await dialog.getByLabel("Project", { exact: true }).selectOption({ label: project });
  }
  await pickReplayModel(page, dialog);
  await dialog.getByLabel("Title").fill(title);
  if (isolated) {
    await dialog.getByRole("switch", { name: /Use a separate worktree/ }).click();
  }
  await dialog.getByRole("button", { name: "Create thread" }).click();
  await dialog.waitFor({ state: "detached" });
  await page.getByRole("log", { name: "Conversation transcript" }).waitFor({ state: "visible" });
}

export async function createScratchThread(page: Page, title: string): Promise<void> {
  await page.getByRole("button", { name: "New scratch thread" }).click();
  const dialog = page.getByRole("dialog", { name: "New thread" });
  await dialog.getByLabel("Project").selectOption({ label: "Scratch (no project)" });
  await pickReplayModel(page, dialog);
  await dialog.getByLabel("Title").fill(title);
  await dialog.getByRole("button", { name: "Create thread" }).click();
  await dialog.waitFor({ state: "detached" });
  await page.getByRole("log", { name: "Conversation transcript" }).waitFor({ state: "visible" });
}

export async function updatePreferencesPatch(
  page: Page,
  patch: Record<string, unknown>,
): Promise<void> {
  const token = process.env.CHORUS_E2E_TOKEN;
  if (!token) throw new Error("CHORUS_E2E_TOKEN is missing");
  await page.evaluate(
    async ({ sessionToken, patchValue }) => {
      await new Promise<void>((resolve, reject) => {
        const protocol = location.protocol === "https:" ? "wss:" : "ws:";
        const socket = new WebSocket(
          `${protocol}//${location.host}/ws?token=${encodeURIComponent(sessionToken)}`,
        );
        const timeout = window.setTimeout(() => {
          socket.close();
          reject(new Error("Preferences update timed out"));
        }, 10_000);
        socket.onopen = () =>
          socket.send(
            JSON.stringify({
              t: "req",
              id: 1,
              method: "preferences.update",
              params: { patch: patchValue },
            }),
          );
        socket.onerror = () => {
          window.clearTimeout(timeout);
          reject(new Error("Preferences update socket failed"));
        };
        socket.onmessage = (event) => {
          const frame = JSON.parse(String(event.data)) as { t?: string; id?: number; ok?: boolean };
          if (frame.id !== 1 || (frame.t !== "res" && frame.t !== "err")) return;
          window.clearTimeout(timeout);
          socket.close();
          if (frame.t === "res" && frame.ok) resolve();
          else reject(new Error("Could not update preferences"));
        };
      });
    },
    { sessionToken: token, patchValue: patch },
  );
}

export async function configureReplayTeamDefaults(
  page: Page,
  reviewersPerTask: number,
): Promise<void> {
  const model = { profileId: "replay", model: "replay-fast" };
  await updatePreferencesPatch(page, {
    teamDefaults: {
      conductor: model,
      routing: {
        easy: [model],
        medium: [model],
        hard: [model],
        hardest: [model],
        reviewers: [{ profileId: "replay", model: "replay-slow" }],
        judges: [model],
      },
      maxParallel: 2,
      reviewersPerTask,
      maxReviewRounds: 1,
      passScore: 80,
      requirePlanApproval: true,
      requireFinalApproval: true,
      checkCommand: null,
      usageCutoffPercent: 100,
    },
  });
  // The page reads preferences once when it connects, so it reloads to see the new defaults.
  await page.reload();
  await sidebarAddProject(page).waitFor({ state: "visible" });
}

/**
 * Starts a team run through the New team run window. Its team starts from the last run's, or
 * from the Replay team defaults before the first run, so the lead is checked to be Replay; the
 * number of reviewers per task is set in the window, as it changes from one test to the next.
 */
export async function proposeTeamPlan(
  page: Page,
  project: string,
  goal: string,
  reviewersPerTask: number,
) {
  await page.getByRole("button", { name: "New team run" }).click();
  const dialog = page.getByRole("dialog", { name: "New team run" });
  await dialog.getByLabel("Project", { exact: true }).selectOption({ label: project });
  await dialog.getByLabel("Goal").fill(goal);
  await dialog.getByRole("button", { name: /^Lead Replay fast/ }).waitFor();
  await dialog.getByRole("button", { name: "More options" }).click();
  await dialog.getByLabel("Reviewers per task").fill(String(reviewersPerTask));
  await dialog.getByRole("button", { name: "Create team run" }).click();
  await dialog.waitFor({ state: "detached" });
  return page.getByRole("region", { name: "Plan approval" });
}
