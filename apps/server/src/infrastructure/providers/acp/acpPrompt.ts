import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

import { ValidationError, type TurnInput } from "@chorus/core";

import type { AgentFacts } from "@/infrastructure/providers/acp/acpMessages.js";

/** The ACP content blocks of one prompt: the text, images as base64, other files as links. */
export async function buildPromptBlocks(input: TurnInput, agent: AgentFacts): Promise<unknown[]> {
  const blocks: unknown[] = [{ type: "text", text: input.text }];
  for (const attachment of input.attachments) {
    if (attachment.kind === "image" && agent.acceptsImages) {
      blocks.push({
        type: "image",
        data: await readAttachment(attachment.path, attachment.name),
        mimeType: attachment.mime,
      });
    } else {
      blocks.push({
        type: "resource_link",
        uri: pathToFileURL(attachment.path).href,
        name: attachment.name,
        mimeType: attachment.mime,
      });
    }
  }
  return blocks;
}

async function readAttachment(path: string, name: string): Promise<string> {
  try {
    return (await readFile(path)).toString("base64");
  } catch (error) {
    throw new ValidationError(`attachment "${name}" could not be read`, { cause: error });
  }
}
