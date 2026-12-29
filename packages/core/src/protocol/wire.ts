import { z } from "zod";

/** Bumped on any breaking frame change; a stale client gets HTTP 426 on /ws. */
export const PROTOCOL_VERSION = 1;
/** Server sends {t:"pong"} at least this often so proxies and sleeping laptops notice dead sockets. */
export const HEARTBEAT_INTERVAL_MS = 20_000;
/** Resume replays at most this many events (and REPLAY_MAX_BYTES); otherwise a fresh snapshot. */
export const REPLAY_MAX_EVENTS = 128;
export const REPLAY_MAX_BYTES = 1_048_576;
/** Per-subscriber backlog; overflowing ends the subscription so the client resubscribes. */
export const SUBSCRIBER_MAX_PENDING = 1_000;

export const TopicSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("shell") }),
  z.object({ kind: z.literal("thread"), threadId: z.string().min(1) }),
  z.object({ kind: z.literal("team"), runId: z.string().min(1) }),
  /** Live text of one item while it runs: a command's output, a thought or a message; unpersisted. */
  z.object({ kind: z.literal("output"), threadId: z.string().min(1), itemId: z.string().min(1) }),
  z.object({ kind: z.literal("terminal"), terminalId: z.string().min(1) }),
  z.object({ kind: z.literal("automation") }),
  /** The owner's settings. Every change comes as a new snapshot; there are no events. */
  z.object({ kind: z.literal("preferences") }),
]);
export type Topic = z.infer<typeof TopicSchema>;

export const ClientFrameSchema = z.discriminatedUnion("t", [
  z.object({
    t: z.literal("req"),
    id: z.number().int().nonnegative(),
    method: z.string().min(1),
    params: z.unknown(),
  }),
  /** `afterSeq` is the last seq the client applied for this topic, or null for a fresh snapshot. */
  z.object({
    t: z.literal("sub"),
    id: z.number().int().nonnegative(),
    topic: TopicSchema,
    afterSeq: z.number().int().nonnegative().nullable(),
  }),
  z.object({ t: z.literal("unsub"), id: z.number().int().nonnegative() }),
  z.object({ t: z.literal("ping") }),
]);
export type ClientFrame = z.infer<typeof ClientFrameSchema>;

export const WireErrorSchema = z.object({ code: z.string(), message: z.string() });
export type WireError = z.infer<typeof WireErrorSchema>;

export const ServerFrameSchema = z.discriminatedUnion("t", [
  z.object({ t: z.literal("res"), id: z.number().int(), ok: z.literal(true), result: z.unknown() }),
  z.object({ t: z.literal("err"), id: z.number().int(), error: WireErrorSchema }),
  /** Full state for the topic as of `seq`. */
  z.object({
    t: z.literal("snap"),
    sub: z.number().int(),
    seq: z.number().int().nonnegative(),
    data: z.unknown(),
  }),
  z.object({
    t: z.literal("ev"),
    sub: z.number().int(),
    seq: z.number().int().positive(),
    event: z.unknown(),
  }),
  /** Replay finished; everything after this is live. */
  z.object({ t: z.literal("sync"), sub: z.number().int(), seq: z.number().int().nonnegative() }),
  /** Output and terminal topics: raw text, never persisted. */
  z.object({
    t: z.literal("out"),
    sub: z.number().int(),
    mode: z.enum(["replace", "append"]),
    text: z.string(),
  }),
  z.object({
    t: z.literal("subend"),
    sub: z.number().int(),
    reason: z.enum(["overflow", "removed", "error", "closed"]),
    message: z.string().optional(),
  }),
  z.object({ t: z.literal("pong") }),
]);
export type ServerFrame = z.infer<typeof ServerFrameSchema>;
