# Design

**Goal.** Read diffs in Orca with the comfort of a dedicated app.

**Approaches considered.** An editor tab with a Git worker (chosen); a sandboxed viewer for `.diff`
files only (no Git, no pull requests); a side panel (too narrow for side by side).

**Out of scope.** Conflict resolution, AI summaries, SSH and WSL workspaces.

## Constraints

- Git is read-only on the repository: the real index is never touched. Untracked files go through a
  temporary copy of the index (`GIT_INDEX_FILE` and `git add --intent-to-add`).
- The only writes are `.diff-viewer/Diff.diffview` and its line in `.git/info/exclude`. A symbolic
  link in that place is refused.
- That file holds only the workspace's id, never a source, so a booby-trapped repository cannot
  choose what the worker runs.
- Refs are resolved to a SHA before use. No external diff, textconv, fsmonitor or hook runs.
- Orca limits a worker's answer to 1 MiB, so the diff is sent in chunks, up to 64 MiB in all.
- The content of a diff is never injected as HTML, only through `textContent`.

## Modules

| File | Role |
| --- | --- |
| `shared/protocol.ts` | `Source` types and the messages between editor and worker |
| `worker/git.ts` | Runs `git` and `gh`, turns a `Source` into diff text |
| `worker/main.ts` | Command, handlers, repository watching |
| `editor/diff.ts` | Parses the diff and builds the rows (pure) |
| `editor/highlight.ts` | Highlights by block, on demand |
| `editor/glass.ts` | Interruptible spring and refraction lens |
| `editor/i18n.ts` | French texts; English is the key |
| `editor/main.ts` | Interface: virtualized rows, file tree, search, sources |

## Cases to keep working

1. A deleted line `-- x` reads `--- x` inside a hunk: it is not a header.
2. A repository without commits, and untracked files.
3. Paths with spaces, accents or escaped bytes; renames; binary files.
4. A diff of several MiB cut into chunks comes back identical.
5. A ref starting with `-`, or a path leaving the repository, is refused.
