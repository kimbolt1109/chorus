import { createServer, type Server } from "node:http";
import { expect, test, type Page } from "@playwright/test";

import { addProject, createGitRepo, createReplayThread, openApp } from "./support";

function startPreviewServer(): Promise<{ server: Server; url: string }> {
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(
      "<!doctype html><html><head><title>Local preview</title></head><body><h1>Hello Local Preview</h1></body></html>",
    );
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        reject(new Error("The local preview server did not report a port"));
        return;
      }
      resolve({ server, url: `http://127.0.0.1:${address.port}/` });
    });
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

function sendButton(page: Page) {
  return page.getByRole("button", { name: /^(Send|Queue) message$/ });
}

test("right panel comments, edits files, previews a local server, and degrades for pull requests", async ({
  page,
}, info) => {
  const { server, url } = await startPreviewServer();
  try {
    const repoPath = createGitRepo(info);
    await openApp(page);
    await addProject(page, repoPath, "Panel workspace");
    await createReplayThread(page, "Panel smoke thread", false, "Panel workspace");

    // "show me everything" writes replay-demo.md through three approvals and one question.
    const composer = page.getByRole("textbox", { name: "Message", exact: true });
    await composer.fill("show me everything");
    await sendButton(page).click();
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

    // Diff: uncommitted scope, an inline comment, and the echo it produces.
    await page.getByRole("button", { name: "Right panel" }).click();
    await page.getByRole("tab", { name: "Diff" }).click();
    await page.getByLabel("Diff scope").selectOption("uncommitted");
    await expect(page.getByRole("button", { name: /replay-demo\.md/ })).toBeVisible();
    await page
      .getByRole("button", { name: /^Add a comment on new line \d+$/ })
      .first()
      .click();
    await page.getByLabel("Diff comment").fill("Needs a clearer heading");
    await page.getByRole("button", { name: "Add to thread" }).click();
    await expect(
      page.getByRole("region", { name: "Notifications" }).getByText("Comment added to composer"),
    ).toBeVisible();
    const references = page.getByLabel("Review references");
    await expect(references.getByText(/replay-demo\.md:\d+/)).toBeVisible();
    await sendButton(page).click();
    await expect(page.getByText("Replay echo. You wrote:").last()).toBeVisible();
    await expect(page.getByText("Needs a clearer heading").first()).toBeVisible();
    await expect(references).toHaveCount(0);

    // Files: edit README.md, save it, and prove the write survived a reload.
    await page.getByRole("tab", { name: "Files" }).click();
    await openFile(page, "README");
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    const editor = page.getByLabel("File editor");
    await expect(editor).toBeVisible();
    await editor.fill((await editor.inputValue()) + "\nEdited through Chorus.\n");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(
      page.getByRole("region", { name: "Notifications" }).getByText("File saved"),
    ).toBeVisible();

    await page.reload();
    await page.getByRole("log", { name: "Conversation transcript" }).waitFor();
    await page.getByRole("button", { name: "Right panel" }).click();
    await page.getByRole("tab", { name: "Files" }).click();
    await openFile(page, "README");
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await expect(page.getByLabel("File editor")).toHaveValue(/Edited through Chorus/);

    // Preview: open the loopback server, then send an annotation into the thread.
    await page.getByRole("tab", { name: "Preview" }).click();
    await page.getByLabel("Preview URL").fill(url);
    await page.getByRole("button", { name: "Open", exact: true }).click();
    const preview = page.frameLocator('iframe[title="Local preview"]');
    await expect(preview.getByRole("heading", { name: "Hello Local Preview" })).toBeVisible({
      timeout: 20_000,
    });
    await page.getByRole("button", { name: "Annotate for thread" }).click();
    await page.getByLabel("Area or selector").fill("#hero");
    await page.getByLabel("Annotation note").fill("The headline is too small");
    await page.getByRole("button", { name: "Attach to thread" }).click();
    await expect(
      page.getByRole("region", { name: "Notifications" }).getByText("Annotation added to composer"),
    ).toBeVisible();
    await expect(
      page.getByLabel("Review references").getByText(/127\.0\.0\.1:\d+.*#hero/),
    ).toBeVisible();
    await sendButton(page).click();
    await expect(page.getByText("The headline is too small").first()).toBeVisible();

    // Pull request: the temp repo has no GitHub origin, so the panel degrades cleanly.
    await page.getByRole("tab", { name: "Pull request" }).click();
    await expect(page.getByText("Pull requests unavailable")).toBeVisible({ timeout: 30_000 });
  } finally {
    await closeServer(server);
  }
});

async function openFile(page: Page, query: string): Promise<void> {
  await page.getByLabel("Search files").fill(query);
  await page.getByRole("button", { name: `${query}.md` }).click();
  await expect(page.getByRole("button", { name: "Edit", exact: true })).toBeVisible();
}
