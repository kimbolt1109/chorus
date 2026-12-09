# ADR 027: Folder browse and search in Add project

Date: 2026-12-09
Status: accepted

## Context

Add project was two plain text boxes. The owner had to type a full path from memory. The web app
cannot open a native folder dialog: Tauri's dialog plugin is not in the shell, and a paired phone
or a browser tab has no way to reach the host's folders anyway. Only the server can see the disk.

## Decision

- Two new RPC methods, `folders.browse` and `folders.search`, defined in
  `packages/core/src/protocol/folders.ts` and answered by `FolderService` in the server.
- Both are **host session only**. A paired device gets `Only the host session can browse folders`.
  Adding a project by typing a path is unchanged (`projects.add`), so a paired device can still do
  that; it just cannot list this PC's folders.
- `folders.browse` with no path lists places: home, Desktop, Documents, Downloads, OneDrive, the
  parents of existing projects and the drives. With a path it lists subfolders only, sorted without
  regard to case, each with `isGitRepo` and `isProject`. It accepts `~`, `C:`, forward slashes,
  trailing slashes and UNC paths (browse only). A file path lists its folder; a missing path is a
  `ValidationError`; a folder Windows denies is skipped quietly.
- `folders.search` is a bounded breadth-first walk from the roots (home, parents of existing
  projects, folders whose name contains "project", common code folders, OneDrive, one level of
  other drives). It stops at depth 4, 1200 ms or 8000 directory reads and then says `partial: true`.
  It skips `node_modules`, `.git`, `dist`, `build`, `target`, `.next`, caches, `AppData`, `Windows`,
  `Program Files*`, the recycle bin, Python environments and Conda trees. A Git repository is a hit
  but its inside is not searched.
- Ranking: exact, prefix, word-start and close-together letter matches, a path-segment match (so
  "side proj" finds `Side projects`), a Git bonus, a recency bonus and a depth penalty. Letters
  scattered far apart in a long name do not count. The weights live in
  `apps/server/src/domain/folders/folderMatch.ts`.
- Listings are cached for 30 seconds (bounded LRU) so each keystroke re-ranks without touching the
  disk. A newer search from the same caller cancels the older one.
- The disk is behind the `FolderFs` port (domain) with `createNodeFolderFs` (infrastructure). The
  environment is passed in from `config.ts`. The architecture test that allows environment reads
  only in `config.ts` caught a fallback to the global environment during the merge, and it was
  removed.
- Desktop and Documents may live in OneDrive under Korean names on this PC. `reg query` for the
  real folders took 1.8 to 8.7 s under load, so the usual places answer at once and the registry
  answer replaces them in the background; the server starts that lookup at boot.
- Web: one folder combobox (empty shows places, a word searches with a 120 ms debounce and drops
  stale answers, a path completes its subfolders and Tab takes the shared start) and a Browse panel
  with a breadcrumb. The name fills in from the folder and stays editable. A folder that is already
  a project says so and cannot be added twice.

## Consequences

Measured on this PC with the built server: places in 25 to 28 ms on the first call; search "side"
cold 91 to 131 ms and warm 8 to 40 ms; other warm queries 14 to 51 ms; browse 2 to 8 ms. Every
measured search finished with `partial: false`.

Not verified: a real permission denial (only the in-memory filesystem covers it), a real UNC share,
a non-Windows run, and a paired phone. The picker's spacing and focus rings were checked by
screenshot in demo mode only.

Open: OneDrive is returned as a place of kind `home` because the core enum has no `onedrive` kind;
a ranking tweak may be wanted if a recent Git repository that only starts with the query keeps
outranking a folder named exactly the query.
