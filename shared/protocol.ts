/** What is compared. An empty `head` in `range` means the working tree. */
export type Source =
  | { kind: 'worktree' | 'unstaged' | 'staged' }
  | { kind: 'commit'; ref: string }
  | { kind: 'range'; base: string; head: string; mergeBase: boolean }
  | { kind: 'files'; left: string; right: string }
  | { kind: 'github'; url: string }

/** `error` is an English text, or its template: `values` fill its {0}, {1}… once translated. */
export type Failure = { ok: false; error: string; values?: string[] }
export type Opened = {
  ok: true
  id: string
  size: number
  /** Null when the source alone is enough to name the diff. */
  label: string | null
  /** Watched root, or null: `repo.changed` names it when it moves. */
  root: string | null
  /** The worker can read back the lines hidden between two hunks. */
  expandable: boolean
  /** Same diff as `known`: no need to download it again. */
  unchanged: boolean
}
export type RepoInfo = {
  ok: true
  git: boolean
  branch: string
  defaultBase: string
  refs: string[]
  commits: { sha: string; subject: string }[]
}

declare module 'orca' {
  interface PluginRequests {
    'repo.info': { input: { workspaceId: string }; output: RepoInfo | Failure }
    'diff.open': {
      input: { workspaceId: string; source: Source; known?: string }
      output: Opened | Failure
    }
    'diff.chunk': {
      input: { id: string; offset: number }
      output: { ok: true; text: string; next: number } | Failure
    }
    'diff.lines': {
      input: { id: string; path: string; from: number; to: number }
      output: { ok: true; lines: string[]; total: number } | Failure
    }
  }
  interface PluginPanelEvents {
    'repo.changed': { root: string }
  }
}
