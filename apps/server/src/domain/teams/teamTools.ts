import { TaskResultSchema } from "@chorus/core";
import { z } from "zod";

import { MAX_INBOX_LIMIT } from "./teamInbox.js";
import type { TeamToolDescriptor } from "./teamPorts.js";

export const MAX_MESSAGE_CHARS = 20_000;

/** What every agent is told of these tools when its CLI connects. */
export const TEAM_TOOLS_INSTRUCTIONS =
  "You are one agent of a team run by Uriel, and these tools reach the others. team_status shows every task, who works on it and what it changed. ask_agent asks one agent a question and waits for the answer, up to a minute. team_post leaves a finished fact that others need. team_inbox shows what was sent to you since you last looked. Name an agent by its task id, its label or its thread id. Most tasks need none of this: do not report progress or think aloud here, and do not wait for a reply to a post.";

const text = z.string().min(1).max(MAX_MESSAGE_CHARS);

export const TeamStatusArgsSchema = z.strictObject({});
export const TeamPostArgsSchema = z.strictObject({ to: z.string().min(1), text });
export const TeamInboxArgsSchema = z.strictObject({
  limit: z.number().int().min(1).max(MAX_INBOX_LIMIT).optional(),
  all: z.boolean().optional(),
});
export const AskAgentArgsSchema = z
  .strictObject({
    to: z.string().min(1).optional(),
    /** The name `to` had before; an agent that was started then still uses it. */
    targetThreadId: z.string().min(1).optional(),
    question: text,
  })
  .refine((args) => args.to !== undefined || args.targetThreadId !== undefined, {
    path: ["to"],
    message: "say whom to ask",
  });
export const ReportStatusArgsSchema = z.strictObject({ message: text });
export const SubmitResultArgsSchema = TaskResultSchema;

/** Claude Code shows an agent only the names of most MCP tools until it searches for them. */
const ALWAYS_LOADED = { "anthropic/alwaysLoad": true };

const DESCRIPTORS: readonly Omit<TeamToolDescriptor, "_meta">[] = [
  {
    name: "team_status",
    description:
      "List the tasks of this run, one line each: id, title, status, the agent on it and the files it changed.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "team_post",
    description:
      'Send a message. `to` is a task id, an agent label or a thread id, "conductor", "all" for everyone, or "user" for the person who owns the project.',
    inputSchema: {
      type: "object",
      properties: {
        to: { type: "string", minLength: 1 },
        text: { type: "string", minLength: 1, maxLength: MAX_MESSAGE_CHARS },
      },
      required: ["to", "text"],
      additionalProperties: false,
    },
  },
  {
    name: "team_inbox",
    description:
      "Read the messages sent to you or to everyone since you last looked. `all` shows older ones and your own too.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", minimum: 1, maximum: MAX_INBOX_LIMIT },
        all: { type: "boolean" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "ask_agent",
    description:
      'Ask another agent of this run a direct question and wait for a short answer. `to` is a task id, an agent label, a thread id or "conductor".',
    inputSchema: {
      type: "object",
      properties: {
        to: { type: "string", minLength: 1 },
        question: { type: "string", minLength: 1, maxLength: MAX_MESSAGE_CHARS },
      },
      required: ["to", "question"],
      additionalProperties: false,
    },
  },
  {
    name: "report_status",
    description: "Tell everyone in this run, the owner included, how far you are.",
    inputSchema: {
      type: "object",
      properties: {
        message: { type: "string", minLength: 1, maxLength: MAX_MESSAGE_CHARS },
      },
      required: ["message"],
      additionalProperties: false,
    },
  },
  {
    name: "submit_result",
    description:
      "Store the result of your task. A chorus-result block at the end of your reply replaces it.",
    inputSchema: {
      type: "object",
      properties: {
        summary: { type: "string", minLength: 1 },
        filesChanged: { type: "array", items: { type: "string" } },
        checks: {
          type: "array",
          items: {
            type: "object",
            properties: {
              command: { type: "string" },
              passed: { type: "boolean" },
              note: { type: "string" },
            },
            required: ["command", "passed"],
            additionalProperties: false,
          },
        },
        openQuestions: { type: "array", items: { type: "string" } },
      },
      required: ["summary", "filesChanged", "checks", "openQuestions"],
      additionalProperties: false,
    },
  },
];

export const TEAM_TOOLS: readonly TeamToolDescriptor[] = DESCRIPTORS.map((tool) => ({
  ...tool,
  _meta: ALWAYS_LOADED,
}));
