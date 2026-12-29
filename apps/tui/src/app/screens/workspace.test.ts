import { describe, expect, it } from "vitest";

import { stripAnsi } from "@/ui/ansi.js";
import { fakeHost, press } from "./testHost.js";
import { createFilesScreen, createPullRequestsScreen } from "./workspace.js";

const summary = (number: number) => ({
  number,
  title: `Change ${number}`,
  url: `https://example.test/pull/${number}`,
  state: "open",
  draft: false,
  author: "ada",
  headRefName: `branch-${number}`,
  baseRefName: "main",
  updatedAt: "2026-12-01T10:00:00.000Z",
});

const thread = { id: "t1", projectId: "p1", worktree: null, linkedPr: null };

/** Two open pull requests with the detail of #7 loaded. */
async function openPullRequests() {
  let numbers = [7, 8];
  const fake = fakeHost({
    answers: {
      "git.listPullRequests": () => ({
        available: true,
        reason: null,
        items: numbers.map(summary),
      }),
      "git.getPullRequest": (params) => ({
        ...summary((params as { number: number }).number),
        additions: 1,
        deletions: 1,
        changedFiles: 1,
        mergeable: "yes",
        checks: [],
        comments: [{ author: "ben", body: `About ${(params as { number: number }).number}` }],
      }),
      "git.linkPullRequest": () => ({ ok: true }),
      "git.mergePullRequest": () => ({ ok: true }),
    },
    state: {
      screen: "pullRequests",
      thread: { thread, runs: [], items: [], requests: [], hasOlder: false } as never,
    },
  });
  const screen = createPullRequestsScreen(fake.host);
  await screen.enter();
  await screen.key({ kind: "open" }, press("enter"));
  return {
    fake,
    screen,
    list: (next: number[]) => {
      numbers = next;
    },
    type: (letter: string) => screen.key({ kind: "insert", text: letter }, press(letter)),
    down: () => screen.key({ kind: "move", delta: 1 }, press("j")),
    shown: () => screen.view(140, 30).map(stripAnsi).join("\n"),
  };
}

describe("the selected pull request", () => {
  it("is never shown with the detail of another one", async () => {
    const { down, shown, screen } = await openPullRequests();
    expect(shown()).toContain("About 7");
    await down();
    expect(shown()).not.toContain("About 7");
    await screen.key({ kind: "open" }, press("enter"));
    expect(shown()).toContain("About 8");
  });

  it("is the one that is opened and linked, also before its detail was loaded", async () => {
    const { fake, down, type } = await openPullRequests();
    await down();
    await type("o");
    expect(fake.openedUrls).toEqual(["https://example.test/pull/8"]);
    await type("l");
    expect(fake.calls.find(({ method }) => method === "git.linkPullRequest")?.params).toEqual({
      threadId: "t1",
      pullRequest: {
        number: 8,
        url: "https://example.test/pull/8",
        title: "Change 8",
        state: "open",
      },
    });
  });

  it("is named before the merge, and stays the one that is merged", async () => {
    const { fake, screen, down, type } = await openPullRequests();
    await type("m");
    expect(fake.forms.at(-1)?.title).toBe("Merge pull request #7");
    await down();
    await screen.submit?.("merge", "", { method: "squash" });
    expect(fake.calls.find(({ method }) => method === "git.mergePullRequest")?.params).toEqual({
      projectId: "p1",
      threadId: "t1",
      number: 7,
      method: "squash",
    });
  });
});

describe("the files of a second search", () => {
  it("can be edited at once when the first one was found before too", async () => {
    const fake = fakeHost({
      answers: {
        "files.search": () => [{ path: "notes.md", kind: "file" }],
        "files.read": () => ({ text: "old", truncated: false, binary: false }),
      },
      state: { thread: { thread, runs: [], items: [], requests: [], hasOlder: false } as never },
    });
    let edited = "";
    fake.host.editText = async (path) => {
      edited = path;
      return null;
    };
    const screen = createFilesScreen(fake.host);
    await screen.enter();
    for (const words of ["notes", "note"]) {
      await screen.submit?.("search", words);
      expect(screen.view(120, 24).map(stripAnsi).join("\n")).toContain("old");
      edited = "";
      await screen.key({ kind: "insert", text: "e" }, press("e"));
      expect(edited).toBe("notes.md");
    }
  });
});

describe("a file that cannot be read", () => {
  /** Files with a.md and b.md found, and the second one unreadable until `repair` is called. */
  async function found() {
    let isBroken = true;
    const fake = fakeHost({
      answers: {
        "files.search": () => ["a.md", "b.md"].map((path) => ({ path, kind: "file" })),
        "files.read": (params) => {
          const { path } = params as { path: string };
          if (path === "b.md" && isBroken) throw new Error("Access to b.md is denied");
          return { text: `text of ${path}`, truncated: false, binary: false };
        },
      },
    });
    const screen = createFilesScreen(fake.host);
    await screen.submit?.("search", "md");
    const draw = async () => {
      const shown = screen.view(120, 24).map(stripAnsi).join("\n");
      await new Promise((resolve) => setTimeout(resolve, 0));
      return shown;
    };
    const move = (delta: 1 | -1) =>
      screen.key({ kind: "move", delta }, press(delta === 1 ? "j" : "k"));
    await move(1);
    return {
      screen,
      draw,
      move,
      repair: () => {
        isBroken = false;
      },
      reads: () =>
        fake.calls.filter(
          ({ method, params }) =>
            method === "files.read" && (params as { path: string }).path === "b.md",
        ).length,
    };
  }

  it("is asked for once, however often it is drawn, and says why", async () => {
    const { draw, reads } = await found();
    for (let turn = 0; turn < 10; turn += 1) await draw();
    expect(reads()).toBe(1);
    expect(await draw()).toContain("Access to b.md is denied");
    expect(await draw()).toContain("r try again");
  });

  it("is asked for again with r", async () => {
    const { screen, draw, reads, repair } = await found();
    await draw();
    repair();
    await screen.key({ kind: "insert", text: "r" }, press("r"));
    await draw();
    expect(await draw()).toContain("text of b.md");
    expect(reads()).toBe(2);
  });

  it("is asked for again when it is selected again", async () => {
    const { draw, move, reads, repair } = await found();
    await draw();
    await move(-1);
    expect(await draw()).toContain("text of a.md");
    expect(reads()).toBe(1);
    repair();
    await move(1);
    await draw();
    expect(await draw()).toContain("text of b.md");
    expect(reads()).toBe(2);
  });

  it("does not stay on the screen as it was read before", async () => {
    let isGone = false;
    const fake = fakeHost({
      answers: {
        "files.search": () => [{ path: "a.md", kind: "file" }],
        "files.read": () => {
          if (isGone) throw new Error("a.md no longer exists");
          return { text: "text of a.md", truncated: false, binary: false };
        },
      },
    });
    const screen = createFilesScreen(fake.host);
    await screen.submit?.("search", "md");
    const shown = () => screen.view(120, 24).map(stripAnsi).join("\n");
    expect(shown()).toContain("text of a.md");
    isGone = true;
    await screen.key({ kind: "insert", text: "r" }, press("r"));
    expect(shown()).toContain("Not read: a.md no longer exists");
    expect(shown()).not.toContain("text of a.md");
  });

  it("is asked for once when it is the first one found, until it is selected again", async () => {
    const fake = fakeHost({
      answers: {
        "files.search": () => ["b.md", "c.md"].map((path) => ({ path, kind: "file" })),
        "files.read": () => {
          throw new Error("Access to b.md is denied");
        },
      },
    });
    const screen = createFilesScreen(fake.host);
    await screen.submit?.("search", "md");
    for (let turn = 0; turn < 3; turn += 1) {
      expect(screen.view(120, 24).map(stripAnsi).join("\n")).toContain("Access to b.md is denied");
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    const reads = () =>
      fake.calls.filter(({ params }) => (params as { path?: string }).path === "b.md").length;
    expect(reads()).toBe(1);
    await screen.key({ kind: "move", delta: 1 }, press("j"));
    await screen.key({ kind: "move", delta: -1 }, press("k"));
    expect(reads()).toBe(2);
  });
});

describe("an edit that is not saved", () => {
  /** Files with notes.md edited; the server refuses it when `refuse` is called. */
  async function edited() {
    let refuse!: () => void;
    const refused = new Promise((_resolve, reject) => {
      refuse = () => reject(new Error("The file changed on disk"));
    });
    const fake = fakeHost({
      answers: {
        "files.search": () => [{ path: "notes.md", kind: "file" }],
        "files.read": () => ({ text: "old", truncated: false, binary: false }),
        "files.write": () => refused,
      },
      state: {
        screen: "files",
        thread: { thread, runs: [], items: [], requests: [], hasOlder: false } as never,
      },
    });
    fake.host.editText = async () => "my words";
    const screen = createFilesScreen(fake.host);
    await screen.submit?.("search", "notes");
    const editing = screen.key({ kind: "insert", text: "e" }, press("e"));
    return {
      fake,
      screen,
      fail: async () => {
        refuse();
        await editing;
      },
      noticeRows: () => {
        const { modal } = fake.state();
        return modal?.kind === "notice" ? modal.rows.join("\n") : null;
      },
    };
  }

  it("says at once where the text is", async () => {
    const { fail, noticeRows } = await edited();
    await fail();
    expect(noticeRows()).toContain("notes.md was not saved. The file changed on disk");
    expect(noticeRows()).toContain("C:/temp/kept/notes.md");
  });

  it("says so in Files when the owner is there again", async () => {
    const { fake, screen, fail, noticeRows } = await edited();
    screen.leave();
    fake.patch({ screen: "teams" });
    await fail();
    expect(fake.state().modal).toBeNull();
    expect(fake.keptEdits).toEqual([{ title: "notes.md", text: "my words" }]);
    expect(fake.toasts.at(-1)).toEqual({
      kind: "danger",
      text: "Not saved, Files says where your text is: notes.md",
    });

    fake.patch({ screen: "files" });
    await screen.enter();
    expect(noticeRows()).toContain("C:/temp/kept/notes.md");
    fake.patch({ modal: null });
    await screen.enter();
    expect(fake.state().modal).toBeNull();
  });

  it("does not replace what the owner is writing in Files", async () => {
    const { fake, screen, fail, noticeRows } = await edited();
    await screen.key({ kind: "insert", text: "/" }, press("/"));
    await fail();
    expect(fake.state().modal).toMatchObject({ kind: "prompt" });
    expect(fake.toasts.at(-1)?.text).toContain("Files says where");
    fake.patch({ modal: null });
    await screen.key({ kind: "move", delta: 1 }, press("j"));
    expect(noticeRows()).toContain("C:/temp/kept/notes.md");
  });
});
