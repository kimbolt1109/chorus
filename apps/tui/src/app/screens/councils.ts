import type { Council, CouncilSummary, RpcResult } from "@chorus/core";

import { createDialogs } from "./dialogs.js";
import { createListScreen, type ListScreenSpec } from "./listScreen.js";
import { timeAgo } from "./format.js";
import type { Screen, ScreenHost } from "./types.js";

interface CouncilData {
  readonly councils: readonly CouncilSummary[];
  readonly hasOlder: boolean;
}

/** A council read in full, or why it could not be. */
type OpenedCouncil = Council | { readonly problem: string };

function detail(
  data: CouncilData,
  councilId: string | null,
  opened: ReadonlyMap<string, OpenedCouncil>,
): string[] {
  const listed = data.councils.find((candidate) => candidate.id === councilId) ?? data.councils[0];
  if (listed === undefined) {
    return [
      "No councils yet.",
      "",
      "Press n to ask several models the same question and have a chair decide.",
    ];
  }
  const keys = ["n new council · f follow-up · c cancel · r refresh"];
  if (data.hasOlder) keys.push("o older councils");
  const council = opened.get(listed.id);
  if (council === undefined || "problem" in council) {
    const state =
      council === undefined ? "Loading…" : `Could not read this council: ${council.problem}`;
    return [`Question: ${listed.question}`, `Format: ${listed.format}`, "", state, "", ...keys];
  }
  const lines = [
    `Question: ${council.question}`,
    `Format: ${council.format} · status ${council.status} · round ${council.round}/${council.maxVerificationRounds}`,
    `Started ${timeAgo(council.createdAt, Date.now())}${council.error === null ? "" : ` · error: ${council.error}`}`,
    "",
    "Seats:",
  ];
  for (const seat of council.seats) {
    const lens = seat.lens === null ? "" : ` · ${seat.lens}`;
    lines.push(`  ${seat.role.padEnd(8)} ${seat.label} ${seat.status}${lens}`);
  }
  if (council.plan !== null) {
    lines.push("", `Plan: ${council.plan.summary}`);
    for (const sub of council.plan.subproblems.slice(0, 6)) lines.push(`  · ${sub}`);
  }
  if (council.decision !== null) {
    const block = council.decision.rawText;
    lines.push("", "Decision:", ...block.split("\n").slice(0, 16));
    if (block.split("\n").length > 16) lines.push("… open the web council room for the rest");
  } else if (council.answers.length > 0) {
    lines.push(
      "",
      `${council.answers.length} answer(s) in · ${council.critiques.length} critique(s)`,
    );
  }
  lines.push("", ...keys);
  return lines;
}

export function createCouncilsScreen(host: ScreenHost): Screen {
  let selectedId: string | null = null;
  let pages = 1;
  const opened = new Map<string, OpenedCouncil>();
  const dialogs = createDialogs(host);

  async function open(councilId: string): Promise<void> {
    try {
      const { council } = await host.client.request("councils.get", { councilId });
      opened.set(councilId, council);
    } catch (error) {
      opened.set(councilId, { problem: error instanceof Error ? error.message : String(error) });
    }
    host.repaint();
  }

  const spec: ListScreenSpec<CouncilData> = {
    id: "councils",
    title: "Councils",
    help: "j/k select · Enter detail · n new · f follow-up · c cancel · o older · r refresh",

    async load() {
      const councils: CouncilSummary[] = [];
      let cursor: string | null = null;
      for (let read = 0; read < pages; read += 1) {
        const page: RpcResult<"councils.list"> = await host.client.request(
          "councils.list",
          cursor === null ? {} : { cursor },
        );
        councils.push(...page.councils);
        // A server from before the pages sends every council and no cursor.
        cursor = page.nextCursor ?? null;
        if (cursor === null) break;
      }
      for (const id of [...opened.keys()]) if (id !== selectedId) opened.delete(id);
      if (selectedId !== null) void open(selectedId);
      return { councils, hasOlder: cursor !== null };
    },

    onSelect(_host, _data, councilId) {
      selectedId = councilId;
      if (councilId !== null && !opened.has(councilId)) void open(councilId);
    },

    sections(_host, data) {
      return [
        {
          title: "Councils",
          rows: data.councils.map((council) => ({
            id: council.id,
            label: council.question,
            meta: `${council.format} · ${timeAgo(council.createdAt, Date.now())}`,
            badge: council.status,
            tone:
              council.status === "failed"
                ? "danger"
                : council.status === "decided"
                  ? "ok"
                  : "accent",
          })),
        },
      ];
    },

    detail(_host, data, councilId) {
      selectedId = councilId;
      return detail(data, councilId, opened);
    },

    actions: [
      {
        key: "o",
        label: "Older councils",
        async run(_screenHost, data) {
          if (!data.hasOlder) return;
          pages += 1;
          return "refresh";
        },
      },
      {
        key: "enter",
        label: "Council detail",
        async run(screenHost, data) {
          const council = data.councils.find((candidate) => candidate.id === selectedId);
          if (council === undefined) return;
          screenHost.openModal({
            kind: "notice",
            title: `Council · ${council.format}`,
            rows: detail(data, council.id, opened).slice(0, 22),
          });
        },
      },
      {
        key: "n",
        label: "New council",
        async run(screenHost) {
          screenHost.form(
            "New council",
            [
              {
                key: "question",
                label: "Question",
                kind: "text",
                hint: "what the voices should answer",
              },
              {
                key: "format",
                label: "Format",
                kind: "choice",
                choices: ["quick_poll", "council", "debate", "fugu"],
                value: "council",
                hint: "quick poll · council · debate · fugu",
              },
            ],
            "start",
          );
        },
      },
      {
        key: "f",
        label: "Follow-up round",
        async run(screenHost) {
          screenHost.prompt("Follow-up", "Ask the same voices another question", "followUp");
        },
      },
      {
        key: "c",
        label: "Cancel the council",
        async run(screenHost, data) {
          const council = data.councils.find((candidate) => candidate.id === selectedId);
          if (council === undefined) return;
          dialogs.confirm({
            title: "Cancel this council?",
            body: `${council.question}\n\nIts seats stop, and it comes to no decision.`,
            label: "Cancel the council",
            command: "cancel",
            run: async () => {
              await screenHost.client.request("councils.cancel", { councilId: council.id });
              screenHost.toast("success", "Council cancelled.");
              await screen.reload();
            },
          });
        },
      },
    ],
  };

  const screen = createListScreen(host, spec);
  return {
    ...screen,
    async submit(command, value, values) {
      if (await dialogs.submit(command)) return;
      if (command === "start") {
        const question = values?.question?.trim() ?? value.trim();
        if (question === "") {
          host.toast("danger", "A council needs a question.");
          return;
        }
        const format = (values?.format ?? "council") as
          "quick_poll" | "council" | "debate" | "fugu";
        await host.client.request("councils.start", { question, format });
        host.toast("success", "Council started.");
        return;
      }
      const current = selectedId;
      if (current === null) {
        host.toast("info", "Select a council first.");
        return;
      }
      if (command === "followUp") {
        await host.client.request("councils.followUp", { councilId: current, question: value });
        host.toast("success", "Follow-up sent.");
      }
    },
  };
}
