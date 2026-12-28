# Diff Viewer for Orca

Read diffs in a full [Orca](https://github.com/stablyai/orca) tab: `.diff` and `.patch` files, Git
changes, commits, ref comparisons, pairs of files and GitHub pull requests.

![A diff of seven files in unified view](assets/unified.png)

- Unified or side by side, with syntax highlighting and changed words marked.
- A file tree you can filter by name or status, in the same order as the diff.
- Search across the whole diff.
- Hidden lines you can expand.
- Refreshes on its own when a file changes, and keeps your reading position.
- Stays smooth on very large diffs: only the visible rows are drawn (tried with 510,000 lines).
- In English, or in French when Orca is.

Inspired by [Legend Diff](https://github.com/LegendApp/legend-apps); not affiliated with it.

## Open a diff

- Click a `.diff` or `.patch` file. Its source stays available in the tab.
- Click **Diff** in the status bar, press `⌥⌘G` (`Ctrl+Alt+G`), or run “Diff: open changes” to see
  the changes of the current workspace. The button at the top chooses what to compare.

## Keyboard

| Key | Action | Key | Action |
| --- | --- | --- | --- |
| `n` / `p` | next / previous change | `s` | unified / side by side |
| `j` / `k` | next / previous file | `b` | file tree |
| `/` or `⌘F` | search | `f` | filter files |
| `c` | collapse the file | `o` / `r` | source / refresh |

## Requirements and limits

- Orca 1.4.257 or later, and `git`. GitHub sources need a signed-in [`gh`](https://cli.github.com),
  and GitHub refuses diffs of more than 300 files.
- Local workspaces only: no SSH, no WSL. Diffs up to 64 MiB.
- Hidden lines can be expanded for a repository or two files, not for a GitHub source or a `.diff` file.
- Read-only: it does not stage, commit or resolve conflicts.

## What it accesses

The plugin needs Orca's **full access** level, because reading a repository takes a worker that runs
`git`. That worker:

- runs only `git`, to read, and `gh api`, to read the pull request or commit you ask for;
- never changes your index: untracked files go through a temporary copy;
- writes two things in your repository: `.diff-viewer/Diff.diffview`, because Orca only opens an
  editor on a file, and a line in `.git/info/exclude` so that Git ignores it;
- sends nothing anywhere else. No tracking.

Orca words the `workspace:write` permission broadly; the plugin uses it only to open its own tab.
See [docs/design.md](docs/design.md) for the details.

## Develop

```sh
orca plugin types .
orca plugin test .
orca plugin check .
orca plugin dev watch .
```

There is no build step. `editor/vendor/hljs.js` is [highlight.js](https://highlightjs.org)
(BSD-3-Clause, see `editor/vendor/hljs.LICENSE`), packed by `tools/vendor-hljs.mjs`.
`sh tools/check-vendor.sh` checks that copy against npm and known vulnerabilities; CI runs it on every
pull request, with Gitleaks, CodeQL and [Plumber](https://github.com/getplumber/plumber).

## License

[MIT](LICENSE)
