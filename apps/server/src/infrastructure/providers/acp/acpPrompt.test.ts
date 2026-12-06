import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { ValidationError, type Attachment } from "@chorus/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { AgentFacts } from "@/infrastructure/providers/acp/acpMessages.js";
import { buildPromptBlocks } from "@/infrastructure/providers/acp/acpPrompt.js";

const AGENT: AgentFacts = {
  name: null,
  version: null,
  canResume: true,
  canLoad: true,
  canFork: true,
  acceptsImages: true,
  advertisesHttpMcp: false,
  advertisesSystemPromptAppend: false,
};

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "chorus-prompt-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function attachment(overrides: Partial<Attachment>): Attachment {
  return {
    id: "a1",
    kind: "image",
    name: "shot.png",
    mime: "image/png",
    path: join(root, "shot.png"),
    bytes: 3,
    ...overrides,
  };
}

describe("buildPromptBlocks", () => {
  it("sends plain text as one text block", async () => {
    expect(await buildPromptBlocks({ text: "hello", attachments: [] }, AGENT)).toEqual([
      { type: "text", text: "hello" },
    ]);
  });

  it("inlines an image as base64 when the agent accepts images", async () => {
    writeFileSync(join(root, "shot.png"), Buffer.from([1, 2, 3]));
    const blocks = await buildPromptBlocks({ text: "look", attachments: [attachment({})] }, AGENT);
    expect(blocks[1]).toEqual({ type: "image", data: "AQID", mimeType: "image/png" });
  });

  it("links an image as a file when the agent takes no images, and links other files", async () => {
    const image = attachment({});
    const file = attachment({
      id: "a2",
      kind: "file",
      name: "notes.md",
      mime: "text/markdown",
      path: join(root, "notes.md"),
    });
    const blocks = await buildPromptBlocks(
      { text: "t", attachments: [image, file] },
      { ...AGENT, acceptsImages: false },
    );
    expect(blocks.slice(1)).toEqual([
      {
        type: "resource_link",
        uri: pathToFileURL(image.path).href,
        name: "shot.png",
        mimeType: "image/png",
      },
      {
        type: "resource_link",
        uri: pathToFileURL(file.path).href,
        name: "notes.md",
        mimeType: "text/markdown",
      },
    ]);
  });

  it("rejects an image it cannot read with a ValidationError", async () => {
    await expect(
      buildPromptBlocks(
        { text: "t", attachments: [attachment({ path: join(root, "gone.png") })] },
        AGENT,
      ),
    ).rejects.toThrow(ValidationError);
  });
});
