import { DOT_SPRITES, type ProviderProfile } from "@chorus/core";
import { cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, expect, it } from "vitest";

import { badgeForProfile, ProviderBadge, type BadgeProvider } from "./ProviderBadge";

afterEach(cleanup);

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
  ["opencode", "opencode"],
  [undefined, "acp"],
] as const)(
  "maps ACP flavor %s to its provider badge and retains the profile label",
  (flavor, provider) => {
    expect(badgeForProfile({ ...profile, flavor })).toEqual({ provider, label: profile.label });
  },
);

it.each(["claude", "codex", "qwen", "hermes", "tui", "replay"] as const)(
  "preserves the %s identity",
  (kind) => {
    expect(badgeForProfile({ ...profile, kind })).toEqual({ provider: kind, label: profile.label });
  },
);

it("resolves profile ids for custom/qwen/hermes under generic ACP", () => {
  expect(badgeForProfile({ ...profile, id: "qwen-main", flavor: "generic" }).provider).toBe("qwen");
  expect(badgeForProfile({ ...profile, id: "hermes-1", flavor: "generic" }).provider).toBe(
    "hermes",
  );
  expect(
    badgeForProfile({ ...profile, id: "custom-voice", kind: "other" as ProviderProfile["kind"] })
      .provider,
  ).toBe("custom");
});

const VOICE_PROVIDERS: readonly BadgeProvider[] = [
  "claude",
  "codex",
  "agy",
  "opencode",
  "qwen",
  "hermes",
  "tui",
  "acp",
  "replay",
  "custom",
];

it.each(VOICE_PROVIDERS)(
  "renders a dot character SVG instead of two-letter initials inside .prov__mark for %s",
  (provider) => {
    const { container } = render(createElement(ProviderBadge, { provider }));
    const mark = container.querySelector(".prov__mark");
    expect(mark).not.toBeNull();
    expect(mark?.textContent).toBe("");
    expect(mark?.textContent).not.toMatch(/^(Cl|Cx|Ag|Oc|Qw|Hm|Tu|Re|Ac)$/);

    const dotChar = mark?.querySelector(".dot-char");
    expect(dotChar?.getAttribute("data-sprite")).toBe(provider);
    expect(mark?.querySelectorAll("svg circle.dot-char__dot").length).toBeGreaterThan(8);
    expect(container.textContent).toContain(DOT_SPRITES[provider].label);
  },
);
