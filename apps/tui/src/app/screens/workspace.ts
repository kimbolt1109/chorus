import type { PullRequestDetail, PullRequestSummary } from "@chorus/core";

import { createListScreen, type ListScreenSpec } from "./listScreen.js";
import { timeAgo } from "./format.js";
import type { Screen, ScreenHost } from "./types.js";

interface FilesData {
  readonly query: string;
  readonly results: readonly { path: string; kind: "file" | "dir" }[];
}

type FileContent = {
  readonly path: string;
  readonly text: string;
  readonly truncated: boolean;
  readonly binary: boolean;
  readonly mtimeMs?: number;
};

export function createFilesScreen(host: ScreenHost): Screen {
  let query = "";
  const cache = new Map<string, FileContent>();
  const pending = new Set<string>();
  let editing = false;

  function scope() {
    const thread = host.state().thread?.thread;
    return {
      projectId: thread?.projectId ?? host.state().shell.projects[0]?.id ?? null,
      ...(thread === undefined ? {} : { threadId: thread.id }),
    };
  }

  /** Fetches one file into the cache and asks for a repaint; failures leave it out. */
  function fetchContent(path: string): void {
    if (cache.has(path) || pending.has(path)) return;
    pending.add(path);
    void host.client
      .request("files.read", { ...scope(), path })
      .then((file) => {
        cache.set(path, { path, ...file });
      })
      .catch(() => undefined)
      .finally(() => {
        pending.delete(path);
        host.repaint();
      });
  }

  /** Edits a file as it is on disk now: the text on screen can be older than an agent's change. */
  async function editFile(path: string): Promise<"refresh" | void> {
    const target = { ...scope(), path };
    const content = await host.client.request("files.read", target);
    cache.set(path, { path, ...content });
    if (content.binary) {
      host.toast("info", `${path} is binary and cannot be edited.`);
      return;
    }
    // Only the start of a truncated file is here, so saving it would cut off the rest.
    if (content.truncated) {
      host.toast("danger", `${path} is too large to edit in Uriel. Open it in your own editor.`);
      return;
    }
    const edited = await host.editText(path, content.text);
    if (edited === null || edited === content.text) return;
    cache.delete(path);
    try {
      await host.client.request("files.write", {
        ...target,
        text: edited,
        ...(content.mtimeMs === undefined ? {} : { expectedMtimeMs: content.mtimeMs }),
      });
      host.toast("success", `Saved ${path}.`);
    } catch (error) {
      const kept = host.keepEdit(path, edited);
      host.openModal({
        kind: "notice",
        title: "Not saved",
        rows: [
          `${path} was not saved. ${error instanceof Error ? error.message : String(error)}`,
          "",
          "Your text is in this file:",
          kept,
        ],
      });
    }
    return "refresh";
  }

  const spec: ListScreenSpec<FilesData> = {
    id: "files",
    title: "Files",
    help: "/ search · Enter open · e edit · j/k select · r refresh",

    async load() {
      const workspace = host.workspace();
      if (workspace === null) return { query, results: [] };
      const results =
        query.trim() === ""
          ? []
          : ((await host.client.request("files.search", {
              ...scope(),
              query,
              limit: 200,
            })) as { path: string; kind: "file" | "dir" }[]);
      // Preload the first file so the detail pane is never empty after a search.
      const first = results.find((entry) => entry.kind === "file");
      if (first !== undefined)
        await host.client
          .request("files.read", { ...scope(), path: first.path })
          .then((file) => cache.set(first.path, { path: first.path, ...file }))
          .catch(() => undefined);
      return { query, results };
    },

    sections(_host, data) {
      if (data.query.trim() === "") {
        return [{ title: "Workspace", rows: [] }];
      }
      return [
        {
          title: `Matches for "${data.query}"`,
          rows: data.results.slice(0, 60).map((entry) => ({
            id: entry.path,
            label: entry.path,
            meta: entry.kind,
            tone: entry.kind === "dir" ? ("muted" as const) : ("accent" as const),
          })),
        },
      ];
    },

    detail(_host, data, path) {
      if (data.query.trim() === "") {
        return [
          `Workspace: ${host.workspace() ?? "no project"}`,
          "",
          "Press / and type part of a file name or path.",
          "Enter opens the selected file; e edits it in your editor.",
        ];
      }
      if (path === null) {
        return ["Select a file with j/k to read it.", "", "e edits it in $EDITOR."];
      }
      const content = cache.get(path);
      if (content === undefined) {
        fetchContent(path);
        return [path, "", "Loading…"];
      }
      if (content.binary) return [`${content.path} is binary.`];
      const lines = content.text.split("\n").slice(0, 200);
      return [
        content.path,
        content.truncated
          ? "(truncated by the server)"
          : `${content.text.split("\n").length} lines`,
        "",
        ...lines,
      ];
    },

    actions: [
      {
        key: "/",
        label: "Search",
        async run(screenHost) {
          screenHost.prompt("Find a file", "Part of a name or path", "search", query);
        },
      },
      {
        key: "e",
        label: "Edit in your editor",
        async run(screenHost, _data, path) {
          if (path === null) {
            screenHost.toast("info", "Select a text file first.");
            return;
          }
          // Reading the file takes a moment, and a second press must not open a second editor.
          if (editing) return;
          editing = true;
          try {
            return await editFile(path);
          } finally {
            editing = false;
          }
        },
      },
    ],

    onSelect(_screenHost, _data, path) {
      if (path !== null) fetchContent(path);
    },
  };

  const screen = createListScreen(host, spec);
  return {
    ...screen,
    async submit(command, value) {
      if (command !== "search") return;
      query = value;
      cache.clear();
      await screen.enter();
    },
  };
}

interface PrData {
  readonly available: boolean;
  readonly reason: string | null;
  readonly items: readonly PullRequestSummary[];
  readonly detail: PullRequestDetail | null;
}

interface PrTarget {
  readonly projectId: string | null;
  readonly threadId?: string;
  readonly number: number;
}

interface PrComment {
  readonly target: PrTarget;
  readonly text: string;
  /** What the dialog says above the text: why the server refused it, if it did. */
  readonly label: string;
}

function itemFor(data: PrData, rowId: string | null): PullRequestSummary | undefined {
  return data.items.find(({ number }) => String(number) === rowId);
}

export function createPullRequestsScreen(host: ScreenHost): Screen {
  let selectedNumber: number | null = null;
  /** What the merge dialog asked about: the selection can move while it is open. */
  let merging: PrTarget | null = null;
  /** What the comment dialog opened with: the selection can move before the server has answered. */
  let commenting: PrComment | null = null;
  /** The comments that were refused, oldest first, until each is sent again. */
  let refused: readonly PrComment[] = [];

  function scope(): { projectId: string | null; threadId?: string } {
    const thread = host.state().thread?.thread;
    if (thread !== undefined) {
      return {
        projectId: thread.projectId,
        threadId: thread.id,
      };
    }
    return { projectId: host.state().shell.projects[0]?.id ?? null };
  }

  function askForComment(comment: PrComment): void {
    commenting = comment;
    const title = `Comment on pull request #${comment.target.number}`;
    host.prompt(title, comment.label, "comment", comment.text);
  }

  function refusedOn({ projectId, number }: PrTarget): PrComment | undefined {
    return refused.find(({ target }) => target.projectId === projectId && target.number === number);
  }

  async function postComment(opened: PrComment, text: string): Promise<void> {
    const { target } = opened;
    refused = refused.filter((comment) => comment !== opened);
    try {
      await host.client.request("git.commentPullRequest", { ...target, body: text });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const comment = { target, text, label: `Not posted: ${reason}` };
      refused = [...refused, comment];
      const { screen, modal } = host.state();
      if (screen === "pullRequests" && modal === null) {
        askForComment(comment);
      } else {
        const notPosted = `Comment on #${target.number} not posted, press c on it to try again`;
        host.toast("danger", `${notPosted}: ${reason}`);
      }
      return;
    }
    host.toast("success", "Comment posted.");
  }

  const spec: ListScreenSpec<PrData> = {
    id: "pullRequests",
    title: "Pull requests",
    help: "j/k select · Enter detail · c comment · m merge · l link · o open · r refresh",

    async load() {
      const base = scope();
      if (base.projectId === null && base.threadId === undefined) {
        return {
          available: false,
          reason: "Add a project or open a thread to see pull requests.",
          items: [],
          detail: null,
        };
      }
      const list = (await host.client.request("git.listPullRequests", base)) as {
        available: boolean;
        reason: string | null;
        items: PullRequestSummary[];
      };
      let detail: PullRequestDetail | null = null;
      if (selectedNumber !== null) {
        detail = await host.client.request("git.getPullRequest", {
          ...base,
          number: selectedNumber,
        });
      }
      return { available: list.available, reason: list.reason, items: list.items, detail };
    },

    sections(_host, data) {
      return [
        {
          title: data.available ? `Open pull requests (${data.items.length})` : "Pull requests",
          rows: data.items.map((item) => ({
            id: String(item.number),
            label: `#${item.number} ${item.title}`,
            meta: `${item.headRefName} → ${item.baseRefName} · ${item.author}`,
            badge: item.draft ? "draft" : item.state,
            tone: item.draft ? ("muted" as const) : ("accent" as const),
          })),
        },
      ];
    },

    detail(_host, data, rowId) {
      if (!data.available) {
        return [data.reason ?? "Pull requests need the GitHub CLI (`gh`) signed in."];
      }
      const selected = itemFor(data, rowId);
      if (selected === undefined) return ["Select a pull request."];
      const { detail } = data;
      if (detail?.number !== selected.number)
        return [`#${selected.number} ${selected.title}`, "", "Enter loads the detail."];
      return [
        `#${detail.number} ${detail.title}`,
        `${detail.state}${detail.draft ? " (draft)" : ""} · ${detail.author} · updated ${timeAgo(detail.updatedAt, Date.now())}`,
        `+${detail.additions} −${detail.deletions} across ${detail.changedFiles} file(s) · mergeable ${detail.mergeable ?? "unknown"}`,
        "",
        "Checks:",
        ...(detail.checks.length === 0
          ? ["  none"]
          : detail.checks
              .slice(0, 8)
              .map((check) => `  ${check.conclusion ?? check.status} · ${check.name}`)),
        "",
        "Comments:",
        ...(detail.comments.length === 0
          ? ["  none"]
          : detail.comments
              .slice(-5)
              .map(
                (comment) =>
                  `  ${comment.author}: ${comment.body.split("\n")[0]?.slice(0, 60) ?? ""}`,
              )),
        "",
        "c comment · m merge · l link/unlink · o open in browser",
      ];
    },

    onSelect(_screenHost, _data, rowId) {
      selectedNumber = rowId === null ? null : Number(rowId);
    },

    actions: [
      {
        key: "enter",
        label: "Load the pull request",
        async run() {
          return "refresh";
        },
      },
      {
        key: "c",
        label: "Comment",
        async run() {
          if (selectedNumber === null) return;
          const target = { ...scope(), number: selectedNumber };
          askForComment(refusedOn(target) ?? { target, text: "", label: "Your comment" });
        },
      },
      {
        key: "m",
        label: "Merge",
        async run(screenHost) {
          if (selectedNumber === null) return;
          merging = { ...scope(), number: selectedNumber };
          screenHost.form(
            `Merge pull request #${selectedNumber}`,
            [
              {
                key: "method",
                label: "Method",
                kind: "choice",
                choices: ["squash", "merge", "rebase"],
                value: "squash",
              },
            ],
            "merge",
          );
        },
      },
      {
        key: "l",
        label: "Link or unlink this thread",
        async run(screenHost, data, rowId) {
          const thread = screenHost.state().thread?.thread;
          const item = itemFor(data, rowId);
          if (thread === undefined || item === undefined) {
            screenHost.toast("info", "Open a thread and select a pull request first.");
            return;
          }
          const linked = thread.linkedPr?.number === item.number;
          await screenHost.client.request("git.linkPullRequest", {
            threadId: thread.id,
            pullRequest: linked
              ? null
              : { number: item.number, url: item.url, title: item.title, state: item.state },
          });
          screenHost.toast("success", linked ? "Unlinked." : "Linked to this thread.");
          return "refresh";
        },
      },
      {
        key: "o",
        label: "Open in the browser",
        async run(screenHost, data, rowId) {
          const item = itemFor(data, rowId);
          if (item !== undefined) screenHost.openUrl(item.url);
          else screenHost.toast("info", "Select a pull request first.");
        },
      },
    ],
  };

  const screen = createListScreen(host, spec);
  return {
    ...screen,
    async submit(command, value, values) {
      if (command === "comment" && commenting !== null) await postComment(commenting, value);
      if (command === "merge" && merging !== null) {
        const target = merging;
        const method = (values?.method ?? "squash") as "merge" | "squash" | "rebase";
        await host.client.request("git.mergePullRequest", { ...target, method });
        host.toast("success", `Merged #${target.number} (${method}).`);
      }
    },
  };
}
