# ADR 007: Checkpoint snapshots treat nested repositories as opaque, and restore judges ignores by the checkpoint

Date: 2026-12-06
Status: accepted

## Context

A checkpoint is the tree of the whole working tree, built in a throwaway index with
`read-tree HEAD`, `add -A`, `write-tree`. Restoring writes the checkpoint's files back and
deletes files created since. Review of the first implementation found three ways agents break it:

- `git add -A` exits 128 when the tree holds a repository with no commit yet (`git init`,
  `cargo new`). Every snapshot, diff to the working tree and restore then throws.
- A repository with commits, or a Chorus task worktree placed inside the repository, is added as
  a gitlink. Restore classified it as a removal and could not delete it, after it had already
  removed other files.
- Removal candidates were judged by the ignore rules at restore time. When the run edited
  `.gitignore`, an ignored `.env` was deleted and a file the run created and then ignored stayed.

## Decision

- A directory that is its own repository (found with `git ls-files -o`, entries ending in `/`) is
  excluded from `add -A` with `:(top,exclude,literal)` pathspecs. Snapshots never contain it.
  Tracked submodules still record the commit they are on.
- Restore never deletes or writes into a gitlink path and never deletes a nested repository.
- Restore reads the changes with `diff-tree --raw` so it sees modes. When a `.gitignore` differs
  between the working tree and the checkpoint, it lists every file the checkpoint does not have
  (`ls-files -o` against the checkpoint's tree, no ignore rules), writes the checkpoint's
  `.gitignore` files to a scratch folder and drops the files `git check-ignore --no-index` reports
  as ignored there. Otherwise the plain tree diff is exact and no extra scan runs.
- Order: check every deletion candidate, remove only the paths that block a write (a file where
  a folder is due and the reverse), write the checkpoint's files with `checkout-index -f`, then
  delete the rest. A deletion that fails after the writes is reported with its paths.
- The temporary index is still seeded with `read-tree HEAD`, as the brief says. Seeding it by
  copying the real index would keep the stat cache and make large repositories faster, but it
  breaks with split indexes and changes what a snapshot contains for sparse checkouts and
  force-added ignored files. That is left for a measured need.

## Consequences

- Files inside a nested repository never appear in a checkpoint diff, and a restore leaves them
  as the run left them.
- A `.gitignore` edit makes the next restore scan the whole tree once, ignored folders such as
  `node_modules` included.
- The `infrastructure/git*` code is split by dependency direction: `git-core` (runner, errors,
  repository facts), `git-parsing`, `git-snapshots`, `github`, then `git` (the composition and the
  remaining operations).
