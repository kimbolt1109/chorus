import { ValidationError } from "@chorus/core";

import { hasFactsHeading, visibleText } from "./factsSection.js";
import { decodeText, type FileText } from "./fileText.js";
import type { InstructionFile, InstructionFileName } from "./projectFactsPorts.js";

/** An instruction file as it is now. */
export interface ReadableFile extends FileText {
  readonly key: InstructionFileName;
  /** As the folder spells it. */
  readonly name: string;
  /** Null when the file does not exist yet. */
  readonly bytes: Uint8Array | null;
}

/** The file of a project that takes its new facts. */
export interface ChosenFile extends ReadableFile {
  readonly note: string | null;
  /** The other file, when one of them imports the other: whoever imports it reads both. */
  readonly readWith: ReadableFile | null;
}

const CODE_SPAN = /`[^`]*`/g;
const HOW_CLAUDE_READS_IT = "Claude Code reads it when CLAUDE.md has a line with @AGENTS.md.";

/** The files that can hold facts. Refuses when there is one and none can be read. */
export function readableFiles(agents: InstructionFile, claude: InstructionFile): ReadableFile[] {
  const files = [readable("AGENTS.md", agents), readable("CLAUDE.md", claude)].filter(
    (file) => file !== null,
  );
  const reason = refusalOf(agents) ?? refusalOf(claude);
  if (files.length === 0 && reason !== null) throw new ValidationError(reason);
  return files;
}

/**
 * The one file that every CLI ends up reading: the only one there is, or the one that the other
 * imports. A link is passed over for a plain file, because it most likely leads to it.
 */
export function chooseInstructionFile(
  agents: InstructionFile,
  claude: InstructionFile,
): ChosenFile {
  const [first, second] = readableFiles(agents, claude);
  if (first !== undefined && second !== undefined) return chooseOfBoth(first, second);
  if (first !== undefined) {
    const isMissed = first.key === "AGENTS.md" && claude.state === "missing";
    return { ...first, note: isMissed ? HOW_CLAUDE_READS_IT : null, readWith: null };
  }
  return {
    key: "AGENTS.md",
    name: "AGENTS.md",
    bytes: null,
    text: "",
    encoding: "utf-8",
    note: `This makes a new file. ${HOW_CLAUDE_READS_IT}`,
    readWith: null,
  };
}

function chooseOfBoth(agents: ReadableFile, claude: ReadableFile): ChosenFile {
  if (pointsAt(claude.text, "AGENTS.md")) return { ...agents, note: null, readWith: claude };
  if (pointsAt(agents.text, "CLAUDE.md")) return { ...claude, note: null, readWith: agents };
  if (hasFactsHeading(claude.text) && !hasFactsHeading(agents.text)) {
    return {
      ...claude,
      note: "AGENTS.md does not import CLAUDE.md, so Codex and others that read only AGENTS.md miss this line.",
      readWith: null,
    };
  }
  return {
    ...agents,
    readWith: null,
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
