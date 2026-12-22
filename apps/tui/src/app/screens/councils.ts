import type { Council } from "@chorus/core";

import { createListScreen, type ListScreenSpec } from "./listScreen.js";
import { timeAgo } from "./format.js";
import type { Screen, ScreenHost } from "./types.js";

interface CouncilData {
  readonly councils: readonly Council[];
}

function detail(data: CouncilData, councilId: string | null): string[] {
  const council = data.councils.find((candidate) => candidate.id === councilId) ?? data.councils[0];
  if (council === undefined) {
    return [
      "No councils yet.",
      "",
      "Press n to ask several models the same question and have a chair decide.",
    ];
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
  lines.push("", "n new council · f follow-up · c cancel · r refresh");
  return lines;
}

export function createCouncilsScreen(host: ScreenHost): Screen {
  let selectedId: string | null = null;

  const spec: ListScreenSpec<CouncilData> = {
    id: "councils",
    title: "Councils",
    help: "j/k select · Enter detail · n new · f follow-up · c cancel · r refresh",

    async load() {
      const result = await host.client.request("councils.list", {});
      return { councils: result.councils };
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
      return detail(data, councilId);
    },

    actions: [
      {
        key: "enter",
        label: "Council detail",
        async run(screenHost, data) {
          const council = data.councils.find((candidate) => candidate.id === selectedId);
          if (council === undefined) return;
          screenHost.openModal({
            kind: "notice",
            title: `Council · ${council.format}`,
            rows: detail(data, council.id).slice(0, 22),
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
          await screenHost.client.request("councils.cancel", { councilId: council.id });
          screenHost.toast("success", "Council cancelled.");
          return "refresh";
        },
      },
    ],
  };

  const screen = createListScreen(host, spec);
  return {
    ...screen,
    async submit(command, value, values) {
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
