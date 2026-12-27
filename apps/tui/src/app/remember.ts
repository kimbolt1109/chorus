import type { ProjectFactChange, ProjectFactProposal } from "@chorus/core";

import { expandPastes } from "@/ui/paste.js";
import { setText } from "@/ui/textInput.js";
import type { ScreenHost } from "./screens/types.js";
import type { Modal } from "./state.js";

/** An Enter this soon after the dialog appears was meant for what was there before. */
const GRACE_MS = 500;

interface Shown {
  readonly projectId: string;
  readonly change: ProjectFactChange;
  readonly proposal: ProjectFactProposal;
  readonly hasFileChanged: boolean;
  /** The command as it was typed, which stays in the box until the fact is written. */
  readonly draft: string;
  readonly at: number;
}

export interface Remember {
  /** Asks what the words would write and shows it. Writes nothing. */
  propose(words: string): Promise<void>;
  /** The owner confirmed the dialog: writes exactly what it showed. */
  write(): Promise<void>;
}

/** `/remember`: one line for the project's own instruction file, shown before it is written. */
export function createRemember(
  { client, state, set, toast }: Pick<ScreenHost, "client" | "state" | "set" | "toast">,
  now: () => number,
): Remember {
  let shown: Shown | null = null;

  function show(next: Shown): void {
    shown = next;
    set((previous) => ({ ...previous, modal: rememberQuestion(next) }));
  }

  return {
    async propose(words) {
      const { draft, pastes, thread, launchProjectId } = state();
      const text = expandPastes(words, pastes).trim();
      if (text === "") {
        toast("info", "Usage: /remember <text>");
        return;
      }
      const projectId = thread === null ? launchProjectId : thread.thread.projectId;
      if (projectId === null) {
        toast("info", "This conversation belongs to no project, so there is no file to write to.");
        return;
      }
      const change: ProjectFactChange = { type: "add", text };
      try {
        const proposal = await client.request("projectFacts.propose", { projectId, change });
        if (state().modal !== null) {
          toast("info", "/remember waits in the message box. Press Enter there to look at it.");
          return;
        }
        show({ projectId, change, proposal, hasFileChanged: false, draft: draft.text, at: now() });
      } catch (error) {
        toast("danger", messageOf(error));
      }
    },

    async write() {
      const confirmed = shown;
      if (confirmed === null) return;
      if (now() - confirmed.at < GRACE_MS) {
        show(confirmed);
        return;
      }
      shown = null;
      const { projectId, change, proposal, draft } = confirmed;
      try {
        const result = await client.request("projectFacts.apply", {
          projectId,
          change,
          revision: proposal.revision,
        });
        if (result.status === "changed") {
          show({ ...confirmed, proposal: result.proposal, hasFileChanged: true, at: now() });
          return;
        }
        set((previous) =>
          previous.draft.text === draft
            ? { ...previous, draft: setText(previous.draft, ""), pastes: [] }
            : previous,
        );
        toast("success", `Added to ${result.file}. New agent sessions read it.`);
      } catch (error) {
        toast("danger", messageOf(error));
      }
    },
  };
}

/** The line comes first: a small terminal cuts the dialog off at its end. */
function rememberQuestion({ proposal, hasFileChanged }: Shown): Modal {
  const { file, fileExists, lines, firstLine, note } = proposal;
  const start = lines.findIndex(({ kind }) => kind === "added");
  const above = lines
    .slice(0, start)
    .map(({ text }) => text.trim())
    .findLast((text) => text !== "");
  const place = above === undefined ? "" : `, below: ${above}`;
  return {
    kind: "confirm",
    title: fileExists ? `Add this to ${file}?` : `Make ${file} with this?`,
    body: [
      ...lines.filter(({ kind, text }) => kind === "added" && text !== "").map(({ text }) => text),
      "",
      `Line ${firstLine + start}${place}`,
      ...(hasFileChanged
        ? ["The file changed after you looked, so nothing was written. This is the change now."]
        : ["Agents read it when a new session starts."]),
      ...(note === null ? [] : [note]),
    ].join("\n"),
    label: fileExists ? "Add" : "Make",
    command: "rememberDo",
    argument: null,
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
