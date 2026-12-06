import type { ProviderProfile } from "@chorus/core";
import { expect, it } from "vitest";

import { badgeForProfile } from "./ProviderBadge";

const profile: ProviderProfile = {
  id: "example",
  kind: "acp",
  label: "My provider",
  binaryPath: null,
  enabled: true,
  lean: false,
  maxConcurrentSessions: 2,
};

it.each([
  ["agy", "agy"],
  ["generic", "acp"],
  ["opencode", "acp"],
  [undefined, "acp"],
] as const)(
  "maps ACP flavor %s to its provider badge and retains the profile label",
  (flavor, provider) => {
    expect(badgeForProfile({ ...profile, flavor })).toEqual({ provider, label: profile.label });
  },
);

it.each(["claude", "codex", "replay"] as const)("preserves the %s identity", (kind) => {
  expect(badgeForProfile({ ...profile, kind })).toEqual({ provider: kind, label: profile.label });
});
