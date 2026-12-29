import {
  GroupSchema,
  type Council,
  type CouncilFormat,
  type CouncilSeat,
  type Group,
  type Preferences,
} from "@chorus/core";

/**
 * Demo councils: the Fugu decision from the v2 prototype (decided and running), plus councils
 * started in the demo, which play through their phases on a timer. Answers are canned; only the
 * question, format and start time come from the person using the demo.
 */

type Phase = "decomposing" | "answering" | "cross_checking" | "verifying" | "deciding" | "decided";

const PHASES: Record<CouncilFormat, readonly Phase[]> = {
  quick_poll: ["answering", "deciding", "decided"],
  council: ["answering", "cross_checking", "deciding", "decided"],
  debate: ["answering", "deciding", "decided"],
  fugu: ["decomposing", "answering", "cross_checking", "verifying", "deciding", "decided"],
};

const PHASE_MS = 2500;
const CLAUDE = { profileId: "claude", model: "claude-opus-5.5" };
const CODEX = { profileId: "codex", model: "codex-sol" };
const GEMINI = { profileId: "agy", model: "gemini-3.1-pro" };
const DEEPSEEK = { profileId: "opencode", model: "DeepSeek-V4.1-Flash" };

export function demoCouncilGroups(): Group[] {
  const policy = {};
  const member = (
    id: string,
    ref: { profileId: string; model: string },
    seats: Group["members"][number]["seats"],
    strength: Group["members"][number]["strength"],
  ) => ({ id, ref, seats, strength });
  return [
    GroupSchema.parse({
      id: "balanced",
      name: "Balanced",
      policy,
      members: [
        member("balanced-1", CLAUDE, ["lead", "voice"], "heavy"),
        member("balanced-2", CODEX, ["voice", "builder"], "heavy"),
        member("balanced-3", GEMINI, ["voice"], "standard"),
        member("balanced-4", DEEPSEEK, ["reviewer"], "light"),
      ],
    }),
    GroupSchema.parse({
      id: "thorough",
      name: "Thorough",
      policy,
      members: [
        member("thorough-1", CLAUDE, ["lead", "voice"], "heavy"),
        member("thorough-2", CODEX, ["voice", "reviewer"], "heavy"),
        member("thorough-3", GEMINI, ["voice", "builder"], "standard"),
        member("thorough-4", { profileId: "qwen", model: "Qwen-3.5-Max" }, ["voice"], "standard"),
      ],
    }),
    GroupSchema.parse({
      id: "economy",
      name: "Economy",
      policy,
      members: [
        member("economy-1", CLAUDE, ["lead", "voice"], "light"),
        member("economy-2", CODEX, ["builder"], "light"),
      ],
    }),
  ];
}

export function demoCouncilPreferences(): Pick<Preferences, "groups" | "defaultGroupId"> {
  return { groups: demoCouncilGroups(), defaultGroupId: "balanced" };
}

function seatsFor(format: CouncilFormat): CouncilSeat[] {
  const seat = (
    seatId: string,
    label: string,
    role: CouncilSeat["role"],
    model: CouncilSeat["model"],
  ): CouncilSeat => ({
    seatId,
    label,
    role,
    model,
    lens: null,
    threadId: null,
    status: "done",
    absentReason: null,
  });
  const voices = [
    seat("seat-voice-a", "A", "voice", CLAUDE),
    seat("seat-voice-b", "B", "voice", CODEX),
    seat("seat-voice-c", "C", "voice", GEMINI),
  ];
  const chair = seat("seat-chair", "Chair", "chair", CLAUDE);
  if (format === "fugu") {
    return [
      seat("seat-thinker", "Thinker", "thinker", CLAUDE),
      ...voices,
      seat("seat-verifier", "Verifier", "verifier", DEEPSEEK),
      chair,
    ];
  }
  return [...(format === "debate" ? voices.slice(0, 2) : voices), chair];
}

function decidedCouncil(input: {
  id: string;
  question: string;
  context: string | null;
  projectId: string | null;
  groupId: string | null;
  format: CouncilFormat;
  createdAt: number;
}): Council {
  const at = (seconds: number) => new Date(input.createdAt + seconds * 1000).toISOString();
  const fugu = input.format === "fugu";
  const cross = input.format === "council" || fugu;
  const critique = (
    seatId: string,
    label: string,
    ranking: string[],
    notes: { label: string; strongest: string; problems: string[] }[],
    seconds: number,
    revised: string | null = null,
  ) => ({
    seatId,
    label,
    round: 1,
    rawText: "",
    block: {
      ranking,
      notes,
      changedPosition: revised !== null,
      revisedPosition: revised,
    },
    at: at(seconds),
  });
  const answer = (
    seatId: string,
    label: string,
    seconds: number,
    position: string,
    confidence: "low" | "medium" | "high",
    keyPoints: string[],
  ) => ({
    seatId,
    label,
    round: 1,
    rawText: "",
    block: { position, confidence, keyPoints },
    at: at(seconds),
  });

  return {
    id: input.id,
    projectId: input.projectId,
    groupId: input.groupId,
    question: input.question,
    context: input.context,
    format: input.format,
    status: "decided",
    round: 1,
    maxVerificationRounds: 2,
    seats: seatsFor(input.format),
    plan: fugu
      ? {
          summary: "Decide whether the event store should move to WAL mode.",
          subproblems: [
            "Do the writer stalls come from the rollback journal?",
            "Is the nightly backup safe under WAL?",
            "Which checkpoint policy keeps the -wal file small?",
          ],
          acceptanceChecks: [
            "The recommendation names a checkpoint policy",
            "Backups stay safe under WAL",
            "The dissent is answered",
          ],
          suggestedLenses: [],
        }
      : null,
    answers: [
      answer(
        "seat-voice-a",
        "A",
        72,
        "Yes. WAL removes the writer stalls at almost no cost. Turn it on with synchronous=NORMAL.",
        "high",
        [
          "Readers never block the single writer",
          "A checkpoint on idle keeps the -wal file small",
          "The SQLite we bundle already supports it",
        ],
      ),
      answer(
        "seat-voice-b",
        "B",
        101,
        "Yes, with limits: cap the -wal file at 64 MB and truncate it when the app is idle.",
        "medium",
        [
          "The stalls come from the rollback journal during compaction",
          "Backups must use the backup API, not a file copy",
          "Test power loss on the Windows build first",
        ],
      ),
      ...(input.format === "debate"
        ? []
        : [
            answer(
              "seat-voice-c",
              "C",
              58,
              "No. WAL makes copying the file for backup unsafe, and the nightly job copies it.",
              "medium",
              [
                "The -wal and -shm files must travel with the database",
                "The stalls last 400 ms and happen twice a day",
                "Network-drive installs cannot use WAL",
              ],
            ),
          ]),
    ],
    critiques: cross
      ? [
          critique(
            "seat-voice-a",
            "A",
            ["B", "C"],
            [
              { label: "B", strongest: "it caps the -wal file at 64 MB", problems: [] },
              {
                label: "C",
                strongest: "it spots the unsafe copy",
                problems: ["it offers no safe way to back up"],
              },
            ],
            125,
            "ask for the backup change first",
          ),
          critique(
            "seat-voice-b",
            "B",
            ["A", "C"],
            [
              {
                label: "A",
                strongest: "the simplest rollout, one pragma",
                problems: ["no plan for the nightly backup"],
              },
            ],
            133,
          ),
          critique(
            "seat-voice-c",
            "C",
            ["B", "A"],
            [
              {
                label: "B",
                strongest: "it names the backup API",
                problems: ["it still allows file copies in the test setup"],
              },
            ],
            120,
          ),
        ]
      : [],
    verifications: fugu
      ? [
          {
            seatId: "seat-verifier",
            round: 1,
            rawText: "",
            block: {
              passed: true,
              winningLabel: "B",
              score: 91,
              checks: [
                {
                  check: "The recommendation names a checkpoint policy",
                  met: true,
                  evidence: "Truncate on idle, with journal_size_limit at 64 MB.",
                },
                {
                  check: "Backups stay safe under WAL",
                  met: true,
                  evidence: "The nightly job moves to the backup API; the file copy is removed.",
                },
                {
                  check: "The dissent is answered",
                  met: true,
                  evidence: "C's backup objection is the first next step.",
                },
              ],
              requiredFixes: [],
            },
            at: at(167),
          },
        ]
      : [],
    decision: {
      seatId: "seat-chair",
      round: 1,
      rawText: "",
      fallbackChair: false,
      block: {
        recommendation:
          "Yes. Move the event store to WAL, with synchronous=NORMAL and a checkpoint when the app is idle.",
        reasons: [
          "Readers no longer wait for the writer, which removes the 400 ms stalls during compaction.",
          "synchronous=NORMAL is safe against an app crash; the event log replays what an operating system crash could lose.",
          "A checkpoint when the app is idle keeps the -wal file small without slowing writes.",
        ],
        agreement: "majority",
        dissent: [
          {
            label: "C",
            point:
              "WAL makes copying the file for backup unsafe: the nightly copy would miss what is still in the -wal file.",
          },
        ],
        confidence: "medium",
        openQuestions: ["Which step takes the nightly backup today?"],
        nextSteps: [
          "Switch the nightly backup to `VACUUM INTO`",
          "Add a power-loss test on the Windows build",
        ],
      },
      at: at(fugu ? 219 : 140),
    },
    error: null,
    createdAt: at(0),
    updatedAt: at(fugu ? 219 : 140),
  };
}

const ORDER: Phase[] = [
  "decomposing",
  "answering",
  "cross_checking",
  "verifying",
  "deciding",
  "decided",
];

/** The council as it stood in `phase`: only what was known by then. */
function atPhase(base: Council, phase: Phase, round: number): Council {
  const reached = (target: Phase) => ORDER.indexOf(phase) >= ORDER.indexOf(target);
  const seats = base.seats.map((seat): CouncilSeat => {
    let status: CouncilSeat["status"] = "done";
    if (seat.role === "thinker") status = phase === "decomposing" ? "working" : "done";
    else if (seat.role === "voice") {
      status =
        phase === "decomposing"
          ? "pending"
          : phase === "answering" || (phase === "cross_checking" && base.critiques.length > 0)
            ? "working"
            : "done";
    } else if (seat.role === "verifier") {
      status = phase === "verifying" ? "working" : reached("deciding") ? "done" : "pending";
    } else {
      status = phase === "deciding" ? "working" : phase === "decided" ? "done" : "pending";
    }
    return { ...seat, status };
  });
  return {
    ...base,
    status: phase,
    round,
    seats,
    plan: reached("answering") ? base.plan : null,
    answers: reached("cross_checking") ? base.answers : [],
    critiques: reached("verifying") ? base.critiques : [],
    verifications: reached("deciding") ? base.verifications : [],
    decision: phase === "decided" ? base.decision : null,
  };
}

interface Entry {
  base: Council;
  startedAt: number | null;
  frozen: Phase;
  round: number;
  cancelled: boolean;
}

function phaseOf(entry: Entry, now: number): Phase {
  if (entry.startedAt === null) return entry.frozen;
  const sequence = PHASES[entry.base.format];
  const step = Math.floor((now - entry.startedAt) / PHASE_MS);
  return sequence[Math.min(step, sequence.length - 1)] ?? "decided";
}

function viewOf(entry: Entry, now: number): Council {
  const phase = phaseOf(entry, now);
  const council = atPhase(entry.base, phase, entry.round);
  if (!entry.cancelled) return council;
  return {
    ...council,
    status: "cancelled",
    seats: council.seats.map((seat) =>
      seat.status === "working" ? { ...seat, status: "absent", absentReason: "Cancelled" } : seat,
    ),
  };
}

const stores = new WeakMap<object, Map<string, Entry>>();

function storeFor(key: object, now: number): Map<string, Entry> {
  let store = stores.get(key);
  if (store === undefined) {
    store = new Map();
    const base = {
      question:
        "Should the event store move to WAL mode? Writes stall for about 400 ms during compaction, and the nightly job copies the database file for backup.",
      context: "docs/decisions/009-event-store.md\nsrc/store/eventStore.ts",
      projectId: "ledgerline",
      groupId: "balanced",
      format: "fugu" as const,
    };
    store.set("wal", {
      base: decidedCouncil({ ...base, id: "wal", createdAt: now - 3_600_000 }),
      startedAt: null,
      frozen: "decided",
      round: 1,
      cancelled: false,
    });
    store.set("wal-live", {
      base: decidedCouncil({ ...base, id: "wal-live", createdAt: now - 300_000 }),
      startedAt: null,
      frozen: "verifying",
      round: 1,
      cancelled: false,
    });
    stores.set(key, store);
  }
  return store;
}

/**
 * Answers `councils.*` for the demo. `key` is any object that lives as long as the demo socket;
 * it keeps the councils of one demo apart from another's. Returns undefined for other methods.
 */
export function demoCouncilCall(
  method: string,
  args: Record<string, unknown>,
  key: object,
  now = Date.now(),
): unknown {
  if (!method.startsWith("councils.")) return undefined;
  const store = storeFor(key, now);
  const entryFor = () => {
    const id = args.councilId;
    return typeof id === "string" ? store.get(id) : undefined;
  };
  switch (method) {
    case "councils.list":
      return {
        councils: [...store.values()].map((entry) => viewOf(entry, now)),
        nextCursor: null,
      };
    case "councils.get": {
      const entry = entryFor();
      return entry === undefined ? undefined : { council: viewOf(entry, now) };
    }
    case "councils.start": {
      const question = typeof args.question === "string" ? args.question.trim() : "";
      if (question === "") return undefined;
      const format = (args.format as CouncilFormat | undefined) ?? "council";
      const id = `demo-${store.size + 1}`;
      const entry: Entry = {
        base: decidedCouncil({
          id,
          question,
          context: typeof args.context === "string" ? args.context : null,
          projectId: typeof args.projectId === "string" ? args.projectId : null,
          groupId: typeof args.groupId === "string" ? args.groupId : null,
          format,
          createdAt: now,
        }),
        startedAt: now,
        frozen: "decided",
        round: 1,
        cancelled: false,
      };
      store.set(id, entry);
      return viewOf(entry, now);
    }
    case "councils.followUp": {
      const entry = entryFor();
      if (entry === undefined) return undefined;
      entry.startedAt = now;
      entry.round += 1;
      return viewOf(entry, now);
    }
    case "councils.cancel": {
      const entry = entryFor();
      if (entry === undefined) return undefined;
      entry.frozen = phaseOf(entry, now);
      entry.startedAt = null;
      entry.cancelled = true;
      return viewOf(entry, now);
    }
    default:
      return undefined;
  }
}
