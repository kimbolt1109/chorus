import { z } from "zod";

/** In the data folder while `terminalJoin` is on and the server runs. */
export const TERMINAL_INVITATION_FILE = "terminal-join.json";

/** The setting's name and what the owner has to know before switching it on, for every client. */
export const TERMINAL_JOIN_LABEL = "Let a terminal on this computer join";
export const TERMINAL_JOIN_RISK =
  "Any program that runs as you, agents included, could then read the key and act as you in Uriel.";

/** What a second `uriel` needs to use the server that is already running. */
export const TerminalInvitationSchema = z.object({
  port: z.number().int().min(1).max(65535),
  pid: z.number().int().min(1),
  /** Made for this run of the server, and accepted from this computer only. */
  key: z.string().min(32),
});
export type TerminalInvitation = z.infer<typeof TerminalInvitationSchema>;

/** Reads the file; null for one that is still being written, or that is something else. */
export function parseTerminalInvitation(text: string): TerminalInvitation | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  const parsed = TerminalInvitationSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
