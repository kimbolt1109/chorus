import { z } from "zod";

import { PermissionModeSchema } from "./provider/permissionModes.js";
import { TeamOptionsSchema } from "./team/teamModel.js";

/** User preferences, persisted by the server as JSON. Every field has a default. */
export const PreferencesSchema = z.object({
  theme: z.enum(["system", "light", "dark"]),
  /** "paragraph": assistant text appears at markdown boundaries (<= every 400 ms); "turn": on completion. */
  streaming: z.enum(["paragraph", "turn"]),
  sendKey: z.enum(["enter", "mod-enter"]),
  defaultProfileId: z.string().nullable(),
  defaultMode: PermissionModeSchema,
  /** Desktop/browser notifications when a turn needs approval or a team run hits a gate. */
  notifications: z.boolean(),
  /** Defaults for new team runs; null until the user (or first-run setup) fills the routing table. */
  teamDefaults: TeamOptionsSchema.nullable(),
  /** Remote access: off by default; when on, the server also listens on `host` (LAN/Tailscale IP). */
  remote: z.object({
    enabled: z.boolean(),
    host: z.string(),
    port: z.number().int().min(1).max(65535),
  }),
});
export type Preferences = z.infer<typeof PreferencesSchema>;

export const DEFAULT_PREFERENCES: Preferences = {
  theme: "system",
  streaming: "paragraph",
  sendKey: "enter",
  defaultProfileId: null,
  defaultMode: "ask",
  notifications: true,
  teamDefaults: null,
  remote: { enabled: false, host: "0.0.0.0", port: 4317 },
};
