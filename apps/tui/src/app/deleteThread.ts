import type { RpcResult, Thread } from "@chorus/core";

import type { Modal } from "./state.js";

type KeptWorktree = NonNullable<RpcResult<"threads.delete">["keptWorktree"]>;

/** The question before a thread is deleted. A worktree that belongs to a team run stays with it. */
export function deleteThreadQuestion(thread: Thread): Modal {
  const { worktree } = thread;
  return {
    kind: "confirm",
    title: "Delete this thread?",
    body: [
      "The thread and its transcript are removed. This cannot be undone.",
      ...(worktree === null || thread.team !== null
        ? []
        : [
            "",
            `Its worktree is deleted too, with the ignored files in it, such as .env, which are in no commit. The branch "${worktree.branch}" stays. The worktree is kept if it has uncommitted changes or something else uses it:`,
            worktree.path,
          ]),
    ].join("\n"),
    label: "Delete",
    command: "deleteDo",
    argument: null,
  };
}

/** Shown after a deletion that left the thread's worktree where it is. */
export function keptWorktreeNotice(kept: KeptWorktree): Modal {
  return {
    kind: "notice",
    title: "Thread deleted, but its worktree was kept",
    rows: [kept.reason, kept.path],
  };
}
