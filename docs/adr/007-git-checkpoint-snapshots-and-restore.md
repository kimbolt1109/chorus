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
  between the working tree and the checkpoint, it runs `ls-files --others --directory` against the
  checkpoint's tree so wholly untracked or ignored folders collapse to one entry, writes the
  checkpoint's `.gitignore` files to a scratch folder, checks entries with
  `git check-ignore --no-index`, and expands only folders that the checkpoint's rules do not ignore
  (skipping nested repositories). Otherwise the plain tree diff is exact and no extra scan runs.
- Order: check every deletion candidate, remove only the paths that block a write (a file where
  a folder is due and the reverse), write the checkpoint's files with `checkout-index -f`, then
  delete the rest. A deletion that fails after the writes is reported with its paths.
- After deleting a file created since the checkpoint, `removeEmptyParents` deletes parent folders
  left empty up to the repository root — including folders that already existed empty at checkpoint
  time, because git trees do not record empty directories. Accepted: `git checkout` behaves the
  same way, dropping a folder once it removes the last file in it.
- The temporary index is still seeded with `read-tree HEAD`, as the brief says. Seeding it by
  copying the real index would keep the stat cache and make large repositories faster, but it
  breaks with split indexes and changes what a snapshot contains for sparse checkouts and
  force-added ignored files. That is left for a measured need.

## Consequences

- Files inside a nested repository never appear in a checkpoint diff, and a restore leaves them
  as the run left them.
- A `.gitignore` edit still triggers a `check-ignore` pass against the checkpoint's rules, but
  ignored folders such as `node_modules` collapse to a single entry and are never walked.
- An empty folder that existed at checkpoint time is removed if the run creates a file inside it
  and restore deletes that file, matching `git checkout`.
- The `infrastructure/git*` code is split by dependency direction: `git-core` (runner, errors,
  repository facts), `git-parsing`, `git-snapshots`, `github`, then `git` (the composition and the
  remaining operations).

## 2026-12-27: one index kept per worktree

Reading every file for each snapshot was the measured need. On a repository of 2,000 files, under
the load of a busy machine, a snapshot took 2.3 s; with the index of the last one it takes 1.0 s.

- A snapshot copies `chorus-index-<settings>-<attributes>` from the worktree's own git directory to
  a temporary file, runs `read-tree -m -i HEAD`, stages, writes the tree and renames its index into
  place. The owner's index is never read or written. Without a kept index, or with one that git
  rejects, it reads every file as before.
- The name holds a hash of the `core.*` and `filter.*` settings and of the repository's attribute
  files, because the same bytes become another blob when these change. Attribute files that are
  ignored, or that belong to the user or the system, are not covered.
- The kept index is dated two seconds before its snapshot began. Git trusts a file's size and time
  only when they are older than the index, so an edit during a snapshot is read again by the next.
- An edit that keeps both the size and the modification time of a file is not seen, as with
  `git status`.

## 2026-12-27: when checkpoints are deleted

- Deleting a thread deletes its checkpoints. A merged team run deletes its own and those of its
  threads.
- The checkpoints of a chat that is kept go only when the owner agrees to a reclaim that shows how
  many are older than thirty days. No timer deletes them. Those runs lose `checkpointRef`, so no
  client offers a revert that cannot work.
- Only the refs are deleted. Git frees the space at its next garbage collection.

## 2026-12-27: how the worktree of a deleted thread goes

- Git deletes 40,000 small ignored files in 20 to 31 s, about as long as a client waits for an
  answer. So the worktree is moved to `worktrees/.deleted` in one step, git forgets it, the client
  gets its answer, and the files are deleted afterwards, one folder at a time. What a stop
  interrupts goes at the next start.
- The move leaves a worktree whole that a program still has open, where `git worktree remove` had
  deleted part of it. After eight seconds of trying it is kept and named.
- Only the record of that worktree is dropped. `git worktree prune` would also drop those of
  worktrees on a disk that is not connected.

## 2026-12-27: what git leaves of a worktree it removed

- `git worktree remove` forgets a worktree also when it could not delete all of it: a junction, or
  a file or folder that a program has open. When the folder is below Uriel's `worktrees`, what is left
  is moved to `worktrees/.deleted` at once and deleted afterwards, so Finish and Cancel do not wait
  for it. With programs open in two folders, Cancel took 36 s while it waited and takes 2.3 s now;
  the clients give up after 30 s.
- The worktrees of a repository are made and removed in turns. So the files are moved out before git
  is asked to remove one: at once, or one by one when a program has something in it open. Else git
  deletes them in its turn, and with 15,000 of them the next worktree took 3.1 s instead of 0.16 s.
- What a program has open cannot be moved. It stays with a file `.uriel-removed` in it, and goes when
  the program ends, when the run is finished or cancelled, or when Uriel starts again.
- Only a folder with that file is deleted unasked. A folder that git does not know for another
  reason, such as somebody's `git worktree prune`, may hold files that are in no copy. It stays, and
  the run names it.

## 2026-12-28: a restore stops at links

Git takes an NTFS junction for a plain folder. It lists what is behind one as files of the working
tree, so a restore deleted the owner's files behind a junction made after the checkpoint, and
`checkout-index -f` empties a junction that stands where a file is due.

- Nothing is written or deleted behind a link in a parent folder, wherever it leads.
- A link is taken away itself only where the checkpoint has a file, or a folder of its own with
  files. All that the checkpoint has there is then written, also the files that looked unchanged
  through the link. The owner is told where every such link led: nothing else keeps that.
- Any other link stays, also a new one where the checkpoint has nothing: the owner may have made it,
  such as a linked `node_modules`. It is named when git would list a file behind it, and of a link
  that was there then the files that differ are named. The price: the files behind a link that a
  team's check left in a task folder are committed with the next work there, unless git ignores them.
- The last line of a checkpoint's message lists which of its folders were links
  (`Linked-Folders`), because its tree holds the files behind them like any others. The time a link
  was made cannot say it: one that was only made again is newer, but the checkpoint's files there
  came through a link all the same. With a checkpoint made before this, every link stays.
- `resetWorktreeClean`, which only ever runs in Uriel's own worktrees, first takes away the links that
  stand where a file or folder of the commit is due. Git's own reset and clean go through them.
- Snapshots still go through junctions, as `git add` does.
