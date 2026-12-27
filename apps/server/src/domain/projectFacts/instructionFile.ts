import { ValidationError } from "@chorus/core";

import { hasFactsHeading, visibleText } from "./factsSection.js";
import { decodeText, type FileText } from "./fileText.js";
import type { InstructionFile, InstructionFileName } from "./projectFactsPorts.js";

/** The file of a project that takes its facts, as it is now. */
export interface ChosenFile extends FileText {
  readonly key: InstructionFileName;
  /** As the folder spells it. */
  readonly name: string;
  /** Null when the file does not exist yet. */
  readonly bytes: Uint8Array | null;
  readonly note: string | null;
}

type ReadableFile = Omit<ChosenFile, "note">;

const CODE_SPAN = /`[^`]*`/g;
const HOW_CLAUDE_READS_IT = "Claude Code reads it when CLAUDE.md has a line with @AGENTS.md.";

/**
 * The one file that every CLI ends up reading: the only one there is, or the one that the other
 * imports. A link is passed over for a plain file, because it most likely leads to it.
 */
export function chooseInstructionFile(
  agents: InstructionFile,
  claude: InstructionFile,
): ChosenFile {
  const inAgents = readable("AGENTS.md", agents);
  const inClaude = readable("CLAUDE.md", claude);
  if (inAgents !== null && inClaude !== null) return chooseOfBoth(inAgents, inClaude);
  if (inClaude !== null) return { ...inClaude, note: null };
  if (inAgents !== null) {
    return { ...inAgents, note: claude.state === "missing" ? HOW_CLAUDE_READS_IT : null };
  }
  const reason = refusalOf(agents) ?? refusalOf(claude);
  if (reason !== null) throw new ValidationError(reason);
  return {
    key: "AGENTS.md",
    name: "AGENTS.md",
    bytes: null,
    text: "",
    encoding: "utf-8",
    note: `This makes a new file. ${HOW_CLAUDE_READS_IT}`,
  };
}

function chooseOfBoth(agents: ReadableFile, claude: ReadableFile): ChosenFile {
  if (pointsAt(claude.text, "AGENTS.md")) return { ...agents, note: null };
  if (pointsAt(agents.text, "CLAUDE.md")) return { ...claude, note: null };
  if (hasFactsHeading(claude.text) && !hasFactsHeading(agents.text)) {
    return {
      ...claude,
      note: "AGENTS.md does not import CLAUDE.md, so Codex and others that read only AGENTS.md miss this line.",
    };
  }
  return {
    ...agents,
    note: "CLAUDE.md does not import AGENTS.md, so Claude Code misses this line. A line with @AGENTS.md in CLAUDE.md changes that.",
  };
}

/** An import, or the name alone: that is how git checks out a link on Windows. */
function pointsAt(text: string, name: InstructionFileName): boolean {
  const path = `(?:\\./)?${name.replace(".", "\\.")}`;
  return (
    new RegExp(`^${path}$`, "i").test(text.trim()) ||
    new RegExp(`(?:^|\\s)@${path}(?![\\w/-]|\\.\\w)`, "i").test(
      visibleText(text).replace(CODE_SPAN, ""),
    )
  );
}

function readable(key: InstructionFileName, file: InstructionFile): ReadableFile | null {
  if (file.state !== "found") return null;
  const decoded = decodeText(file.bytes);
  return decoded === null ? null : { key, name: file.name, bytes: file.bytes, ...decoded };
}

function refusalOf(file: InstructionFile): string | null {
  if (file.state === "missing") return null;
  return file.state === "refused"
    ? file.reason
    : `${file.name} is not saved as UTF-8, so Uriel cannot change it without damage. Save it as UTF-8 first.`;
}
