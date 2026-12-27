import { PassThrough } from "node:stream";

import type { AdapterEvent, ProviderAdapter, TurnItem } from "@chorus/core";

import type { ReplayScenario } from "@/infrastructure/providers/replay/scenarios.js";

/** The item a reply under a test's control is written to. */
export const REPLY_ID = "reply";

/** Asks a question, so that the turn stays open while the test writes. */
export const OPEN_TURN: ReplayScenario = {
  id: "open-turn",
  title: "Stays in its turn",
  match: "^build the importer",
  steps: [
    {
      type: "question",
      title: "Go on?",
      questions: [
        { id: "go", prompt: "Go on?", choices: ["yes"], multiSelect: false, allowFreeText: false },
      ],
    },
  ],
};

export interface OpenReply {
  /** The first session of the wrapped adapters says what is written here once it has asked. */
  wrap(replay: ProviderAdapter): ProviderAdapter;
  /** The whole reply so far, as a provider reports it. */
  write(text: string): void;
  /** A notice is saved at once, so when it is there, all that was written before it was handled. */
  mark(id: string): void;
}

/** A reply that grows only when the test says so, inside a turn that plays OPEN_TURN. */
export function createOpenReply(): OpenReply {
  const written = new PassThrough({ objectMode: true });
  let isTaken = false;
  const say = (item: TurnItem): void => void written.write(item);
  return {
    write: (text) =>
      say({ id: REPLY_ID, type: "assistant_message", status: "running", text, streaming: true }),
    mark: (id) => say({ id, type: "notice", status: "completed", level: "info", text: id }),
    wrap: (replay) => ({
      profile: replay.profile,
      capabilities: () => replay.capabilities(),
      probe: () => replay.probe(),
      readQuota: () => replay.readQuota(),
      open: async (options) => {
        const session = await replay.open(options);
        if (isTaken) return session;
        isTaken = true;
        const { events } = session;
        const close = session.close.bind(session);
        session.close = () => {
          written.end();
          return close();
        };
        const more = async function* (): AsyncGenerator<AdapterEvent> {
          for await (const event of events) {
            yield event;
            if (event.type !== "request.opened") continue;
            for await (const item of written as AsyncIterable<TurnItem>) {
              yield { type: "item.updated", item };
            }
          }
        };
        return Object.defineProperty(session, "events", { value: more() });
      },
    }),
  };
}
