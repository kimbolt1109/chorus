import type { RpcResult } from "@chorus/core";

type DiffFile = RpcResult<"git.diff">["files"][number];

const STATUS_BADGE: Record<DiffFile["kind"], "A" | "M" | "D" | "R"> = {
  add: "A",
  modify: "M",
  delete: "D",
  rename: "R",
};

/** The changed files of a diff, with their status badge and `+/-` counts. */
export function DiffFileList({
  files,
  selected,
  onSelect,
}: {
  files: readonly DiffFile[];
  selected: string | null;
  onSelect(path: string): void;
}) {
  return (
    <div className="filelist" role="list" aria-label="Changed files">
      {files.map((file) => {
        const st = STATUS_BADGE[file.kind];
        const label =
          file.kind === "rename" && file.oldPath ? `${file.oldPath} → ${file.path}` : file.path;
        return (
          <button
            type="button"
            className="file"
            key={file.path}
            aria-current={file.path === selected}
            onClick={() => onSelect(file.path)}
          >
            <span className="file__st" data-s={st} aria-label={file.kind}>
              {st}
            </span>
            <span className="path mono truncate" title={label}>
              {label}
            </span>
            <span className="diffstat num">
              {file.additions > 0 && <span className="add">+{file.additions}</span>}
              {file.deletions > 0 && <span className="del">-{file.deletions}</span>}
            </span>
          </button>
        );
      })}
    </div>
  );
}
