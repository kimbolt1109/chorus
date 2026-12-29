import type { PullRequestDetail, PullRequestSummary } from "@chorus/core";

import type { Notice } from "@/app/state.js";
import { detailLines } from "@/views/panel.js";
import { createDialogs } from "./dialogs.js";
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
  /** Why a file could not be read. Drawing it again must not ask again. */
  const failed = new Map<string, string>();
  /** The file the last load read, which its first selection has no need to ask for again. */
  let preloaded: string | null = null;
  let editing = false;
  const dialogs = createDialogs(host, "files");
  /** Where the text of a failed save is, until the owner has seen it. */
  let unsaved: { readonly path: string; readonly notice: Notice } | null = null;

  function tellUnsaved(): boolean {
    if (unsaved === null) return false;
    const isSeen = dialogs.tell(unsaved.notice, {
      kind: "danger",
      text: `Not saved, Files says where your text is: ${unsaved.path}`,
    });
    if (isSeen) unsaved = null;
    return isSeen;
  }

  function scope() {
    const thread = host.state().thread?.thread;
    return {
      projectId: thread?.projectId ?? host.state().shell.projects[0]?.id ?? null,
      ...(thread === undefined ? {} : { threadId: thread.id }),
    };
  }

  /** Reads one file into the cache, or notes why that failed in place of an older text. */
  async function readContent(path: string): Promise<void> {
    try {
      const file = await host.client.request("files.read", { ...scope(), path });
      cache.set(path, { path, ...file });
    } catch (error) {
      cache.delete(path);
      failed.set(path, error instanceof Error ? error.message : String(error));
    }
  }

  function fetchContent(path: string): void {
    if (cache.has(path) || pending.has(path) || failed.has(path)) return;
    pending.add(path);
    void readContent(path).finally(() => {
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
      const reason = error instanceof Error ? error.message : String(error);
      const rows = [`${path} was not saved. ${reason}`, "", "Your text is in this file:", kept];
      unsaved = { path, notice: { kind: "notice", title: "Not saved", rows } };
      tellUnsaved();
    }
    return "refresh";
  }

  const spec: ListScreenSpec<FilesData> = {
    id: "files",
    title: "Files",
    help: "/ search · Enter open · e edit · j/k select · r refresh",

    async load() {
      failed.clear();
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
      preloaded = results.find((entry) => entry.kind === "file")?.path ?? null;
      if (preloaded !== null) await readContent(preloaded);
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

    detail(_host, data, path, width) {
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
      const reason = failed.get(path);
      if (content === undefined && reason !== undefined) {
        return [path, "", ...detailLines([`Not read: ${reason}`], width), "", "r try again"];
      }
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
      if (path === null) return;
      if (path !== preloaded) failed.delete(path);
      preloaded = null;
      fetchContent(path);
    },
  };

  const screen = createListScreen(host, spec);
  return {
    ...screen,
    async enter() {
      tellUnsaved();
      await screen.enter();
    },
    async key(command, key) {
      return tellUnsaved() || (await screen.key(command, key));
    },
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

function itemFor(data: PrData, rowId: string | null): PullRequestSummary | undefined {
  return data.items.find(({ number }) => String(number) === rowId);
}

export function createPullRequestsScreen(host: ScreenHost): Screen {
  let selectedNumber: number | null = null;
  const dialogs = createDialogs(host, "pullRequests");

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

  /** The pull request as it is asked about, wherever the selection is when the answer comes. */
  function targetFor(number: number): PrTarget {
    return { ...scope(), number };
  }

  function about({ projectId, number }: PrTarget): string {
    return `${projectId ?? ""}#${number}`;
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
          const target = targetFor(selectedNumber);
          dialogs.ask({
            title: `Comment on pull request #${target.number}`,
            command: "comment",
            about: about(target),
            label: "Your comment",
            refusal: "Not posted",
            later: `Comment on #${target.number} not posted, press c on it to try again`,
            async send({ text }) {
              await host.client.request("git.commentPullRequest", { ...target, body: text });
              host.toast("success", "Comment posted.");
            },
          });
        },
      },
      {
        key: "m",
        label: "Merge",
        async run(screenHost) {
          if (selectedNumber === null) return;
          const target = targetFor(selectedNumber);
          dialogs.ask({
            title: `Merge pull request #${target.number}`,
            command: "merge",
            about: about(target),
            fields: [
              {
                key: "method",
                label: "Method",
                kind: "choice",
                choices: ["squash", "merge", "rebase"],
                value: "squash",
              },
            ],
            refusal: "Not merged",
            later: `#${target.number} not merged, press m on it to try again`,
            async send({ values }) {
              const method = (values.method ?? "squash") as "merge" | "squash" | "rebase";
              await screenHost.client.request("git.mergePullRequest", { ...target, method });
              screenHost.toast("success", `Merged #${target.number} (${method}).`);
            },
          });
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
      await dialogs.submit(command, value, values);
    },
  };
}
