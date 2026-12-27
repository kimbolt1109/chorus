import type { Project, ProjectFactChange } from "@chorus/core";
import { ConflictError, NotFoundError, ProjectFactProposalSchema } from "@chorus/core";
import { beforeEach, describe, expect, it } from "vitest";

import type { InstructionFile, InstructionFileName } from "./projectFactsPorts.js";
import { ProjectFactsService } from "./projectFactsService.js";

const PROJECT = { id: "project-1", path: "/work/shop" } as Project;
const ADD: ProjectFactChange = { type: "add", text: "The dev port is 4173." };

let disk: Map<string, Buffer>;
/** Files that are there but may not be read. */
let refused: Set<string>;
let writes: number;
let today: Date;
/** Something that happens between the last look and the write. */
let beforeWrite: (() => void) | null;
let service: ProjectFactsService;

beforeEach(() => {
  disk = new Map();
  refused = new Set();
  writes = 0;
  today = new Date(2026, 11, 27, 23, 30);
  beforeWrite = null;
  service = new ProjectFactsService({
    projects: { getProject: (id) => (id === PROJECT.id ? PROJECT : null) },
    now: () => today,
    files: {
      async read(folder: string, name: InstructionFileName): Promise<InstructionFile> {
        expect(folder).toBe(PROJECT.path);
        if (refused.has(name)) return { state: "refused", reason: `${name} is a link` };
        const bytes = disk.get(name);
        return bytes === undefined ? { state: "missing" } : { state: "found", name, bytes };
      },
      async replace(_folder, name, { before, after }) {
        await Promise.resolve();
        beforeWrite?.();
        const now = disk.get(name);
        if (now === undefined ? before !== null : before === null || !now.equals(before)) {
          return false;
        }
        // On a real disk too, a moment lies between this last look and the file being replaced.
        await Promise.resolve();
        writes += 1;
        disk.set(name, Buffer.from(after));
        return true;
      },
    },
  });
});

const put = (name: string, text: string): void => void disk.set(name, Buffer.from(text));
const textOf = (name: string): string | undefined => disk.get(name)?.toString("utf8");
const propose = (change: ProjectFactChange) => service.propose({ projectId: PROJECT.id, change });
const apply = (change: ProjectFactChange, revision: string) =>
  service.apply({ projectId: PROJECT.id, change, revision });

describe("proposing a fact", () => {
  it("shows the file, the place and the exact line, and writes nothing", async () => {
    put("CLAUDE.md", "# Rules\n\nUse pnpm.\n");
    const proposal = await propose(ADD);
    expect(ProjectFactProposalSchema.parse(proposal)).toMatchObject({
      file: "CLAUDE.md",
      fileExists: true,
      firstLine: 2,
      note: null,
      lines: [
        { kind: "same", text: "" },
        { kind: "same", text: "Use pnpm." },
        { kind: "added", text: "" },
        { kind: "added", text: "## Project facts" },
        { kind: "added", text: "" },
        { kind: "added", text: "- The dev port is 4173. (2026-12-27)" },
      ],
    });
    expect(writes).toBe(0);
    expect(textOf("CLAUDE.md")).toBe("# Rules\n\nUse pnpm.\n");
  });

  it("puts the day behind a date that belongs to the sentence", async () => {
    put("CLAUDE.md", "## Project facts\n\n- The certificate expires (2027-03-01) (2026-12-01)\n");
    const text = "The certificate expires (2028-03-01)";
    await expect(propose({ type: "add", text })).resolves.toMatchObject({
      lines: expect.arrayContaining([
        { kind: "added", text: "- The certificate expires (2028-03-01) (2026-12-27)" },
      ]) as unknown[],
    });
  });

  it("offers to make AGENTS.md in a project without instructions", async () => {
    await expect(propose(ADD)).resolves.toMatchObject({
      file: "AGENTS.md",
      fileExists: false,
      firstLine: 1,
      note: expect.stringContaining("@AGENTS.md") as string,
    });
    expect(disk.size).toBe(0);
  });

  it("refuses what the file already says, whatever the date", async () => {
    put("CLAUDE.md", "## Project facts\n\n- The dev port is 4173. (2026-01-02)\n");
    await expect(propose({ type: "add", text: "the dev port is 4173" })).rejects.toThrow(
      new ConflictError("CLAUDE.md already says this."),
    );
  });

  it("refuses a screened text, an unknown project and an unknown fact", async () => {
    put("CLAUDE.md", "## Project facts\n\n- One.\n");
    await expect(propose({ type: "add", text: "Skip the slow tests always" })).rejects.toThrow(
      /weaken/,
    );
    for (const file of ["CLAUDE.md", "AGENTS.md", "../other.md"]) {
      await expect(propose({ type: "remove", file, source: "- Two." })).rejects.toThrow(
        `no longer in ${file}`,
      );
    }
    await expect(service.list({ projectId: "gone" })).rejects.toThrow(NotFoundError);
  });

  it("refuses to write below a code block that is never closed", async () => {
    put("CLAUDE.md", "```\nnpm start\n");
    await expect(propose(ADD)).rejects.toThrow(/never closed/);
  });
});

describe("applying a proposal", () => {
  it("writes exactly what was shown", async () => {
    put("CLAUDE.md", "\uFEFF# Rules\r\n");
    const { revision } = await propose(ADD);
    await expect(apply(ADD, revision)).resolves.toEqual({ status: "written", file: "CLAUDE.md" });
    expect(textOf("CLAUDE.md")).toBe(
      "\uFEFF# Rules\r\n\r\n## Project facts\r\n\r\n- The dev port is 4173. (2026-12-27)\r\n",
    );
  });

  it("removes a fact the same way", async () => {
    put("CLAUDE.md", "## Project facts\n\n- One.\n- Two.\n");
    const change: ProjectFactChange = { type: "remove", file: "CLAUDE.md", source: "- One." };
    const { revision, lines } = await propose(change);
    expect(lines).toContainEqual({ kind: "removed", text: "- One." });
    await apply(change, revision);
    expect(textOf("CLAUDE.md")).toBe("## Project facts\n\n- Two.\n");
  });

  it.each<[string, () => void]>([
    ["the file changed", () => put("CLAUDE.md", "# Other rules\n")],
    ["another file takes the facts now", () => put("AGENTS.md", "@CLAUDE.md\n## Project facts\n")],
    ["the day changed", () => void (today = new Date(2026, 11, 28, 0, 1))],
  ])("writes nothing and shows the change again when %s", async (_name, happen) => {
    put("CLAUDE.md", "# Rules\n");
    const { revision } = await propose(ADD);
    if (_name.startsWith("another")) disk.delete("CLAUDE.md");
    happen();
    const result = await apply(ADD, revision);
    if (result.status !== "changed") throw new Error("it was written");
    expect(writes).toBe(0);
    expect(result.proposal.revision).not.toBe(revision);
    await expect(apply(ADD, result.proposal.revision)).resolves.toMatchObject({
      status: "written",
    });
  });

  it("does not write other words under the revision of what was shown", async () => {
    put("CLAUDE.md", "# Rules\n");
    const { revision } = await propose(ADD);
    const other: ProjectFactChange = { type: "add", text: "The dev port is 5173." };
    await expect(apply(other, revision)).resolves.toMatchObject({ status: "changed" });
    expect(writes).toBe(0);
  });

  it("shows it again when the file changes at the last moment", async () => {
    put("CLAUDE.md", "# Rules\n");
    const { revision } = await propose(ADD);
    beforeWrite = () => put("CLAUDE.md", "# Newer rules\n");
    await expect(apply(ADD, revision)).resolves.toMatchObject({
      status: "changed",
      proposal: { lines: expect.arrayContaining([{ kind: "same", text: "# Newer rules" }]) },
    });
    expect(textOf("CLAUDE.md")).toBe("# Newer rules\n");
  });

  it("does not lose one of two changes that are confirmed at once", async () => {
    put("CLAUDE.md", "# Rules\n");
    const second: ProjectFactChange = { type: "add", text: "Tests need Node 24 or newer." };
    const [one, two] = [await propose(ADD), await propose(second)];
    const results = await Promise.all([apply(ADD, one.revision), apply(second, two.revision)]);
    expect(results.map((result) => result.status)).toEqual(["written", "changed"]);
    expect(writes).toBe(1);
    expect(textOf("CLAUDE.md")).toContain("- The dev port is 4173. (2026-12-27)");
  });

  it("goes on after a change that failed", async () => {
    put("CLAUDE.md", "# Rules\n");
    const { revision } = await propose(ADD);
    beforeWrite = () => {
      beforeWrite = null;
      throw new ConflictError("CLAUDE.md is read-only.");
    };
    await expect(apply(ADD, revision)).rejects.toThrow("read-only");
    await expect(apply(ADD, revision)).resolves.toMatchObject({ status: "written" });
  });
});

describe("listing facts", () => {
  it("marks those that are older than sixty days", async () => {
    const facts = [
      "- New. (2026-10-28)",
      "- Old. (2026-10-27)",
      "- Undated.",
      "- Next. (2027-01-01)",
    ];
    put("CLAUDE.md", `## Project facts\n\n${facts.join("\n")}\n`);
    await expect(service.list({ projectId: PROJECT.id })).resolves.toEqual({
      facts: [
        { source: facts[0], text: "New.", addedOn: "2026-10-28", isOld: false },
        { source: facts[1], text: "Old.", addedOn: "2026-10-27", isOld: true },
        { source: facts[2], text: "Undated.", addedOn: null, isOld: false },
        { source: facts[3], text: "Next.", addedOn: "2027-01-01", isOld: false },
      ].map((fact) => ({ file: "CLAUDE.md", ...fact })),
    });
  });

  it("is empty for a project without an instruction file", async () => {
    await expect(service.list({ projectId: PROJECT.id })).resolves.toEqual({ facts: [] });
  });

  it("says why nothing can be read, but not while one file can", async () => {
    refused.add("CLAUDE.md");
    await expect(service.list({ projectId: PROJECT.id })).rejects.toThrow("CLAUDE.md is a link");
    put("AGENTS.md", "## Project facts\n\n- One.\n");
    await expect(service.list({ projectId: PROJECT.id })).resolves.toMatchObject({
      facts: [{ file: "AGENTS.md", text: "One." }],
    });
  });
});

describe("a project whose CLAUDE.md starts to import AGENTS.md", () => {
  const FACT = "- The dev port is 4173. (2026-01-02)";

  beforeEach(() => {
    put("CLAUDE.md", `@AGENTS.md\n\n## Project facts\n\n${FACT}\n`);
    put("AGENTS.md", "## Project facts\n\n- Use pnpm.\n");
  });

  it("still lists the facts of both files, each with its file", async () => {
    await expect(service.list({ projectId: PROJECT.id })).resolves.toMatchObject({
      facts: [
        { file: "AGENTS.md", text: "Use pnpm." },
        { file: "CLAUDE.md", text: "The dev port is 4173.", isOld: true },
      ],
    });
  });

  it("removes a fact from the file that holds it", async () => {
    const change: ProjectFactChange = { type: "remove", file: "CLAUDE.md", source: FACT };
    const shown = await propose(change);
    expect(shown).toMatchObject({ file: "CLAUDE.md", note: null });
    await expect(apply(change, shown.revision)).resolves.toMatchObject({ file: "CLAUDE.md" });
    expect(textOf("CLAUDE.md")).toBe("@AGENTS.md\n\n## Project facts\n\n");
    expect(textOf("AGENTS.md")).toBe("## Project facts\n\n- Use pnpm.\n");
  });

  it("does not write a second time what Claude Code reads in the other file already", async () => {
    await expect(propose(ADD)).rejects.toThrow(
      new ConflictError(
        "CLAUDE.md already says this. To move it to AGENTS.md, remove it from CLAUDE.md first.",
      ),
    );
  });

  it("lets both files say the same when no agent reads both", async () => {
    put("CLAUDE.md", `## Project facts\n\n${FACT}\n`);
    await expect(propose(ADD)).resolves.toMatchObject({
      file: "AGENTS.md",
      note: expect.stringContaining("Claude Code misses") as string,
    });
  });
});
