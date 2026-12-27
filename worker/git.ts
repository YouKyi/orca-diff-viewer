// Turns a Source into diff text, with the machine's git and gh. Never writes to the repository.
import { execFile } from 'node:child_process'
import { copyFile, mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, delimiter, join, resolve, sep } from 'node:path'
import type { RepoInfo, Source } from '../shared/protocol'

const MIB = 1024 * 1024
const MAX_DIFF = 64 * MIB
const MAX_FILE = 16 * MIB

/** An error meant for the person. The page translates the template, then fills in the values. */
export class UserError extends Error {
  readonly template: string
  readonly values: string[]
  constructor(template: string, ...values: string[]) {
    super(template.replace(/\{(\d)\}/g, (hole, n) => values[n] ?? hole))
    this.template = template
    this.values = values
  }
}

type RunOptions = { cwd?: string; env?: Record<string, string>; codes?: number[]; signal?: AbortSignal }

function run(command: 'git' | 'gh', args: string[], options: RunOptions = {}): Promise<string> {
  return new Promise((done, fail) => {
    execFile(
      command,
      args,
      {
        cwd: options.cwd,
        signal: options.signal,
        maxBuffer: MAX_DIFF,
        encoding: 'utf8',
        env: {
          ...process.env,
          // Started from the Finder, the app does not have the shell's PATH.
          PATH: [process.env.PATH, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'].filter(Boolean).join(delimiter),
          LC_ALL: 'C',
          GIT_OPTIONAL_LOCKS: '0',
          GIT_TERMINAL_PROMPT: '0',
          GH_PROMPT_DISABLED: '1',
          ...options.env
        }
      },
      (error, stdout, stderr) => {
        if (!error || options.codes?.includes(error.code as unknown as number)) return done(stdout)
        const code = String(error.code)
        if (code === 'ENOENT') fail(new UserError('Command “{0}” not found.', command))
        else if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') fail(new UserError('The diff is too large (over 64 MiB).'))
        else if (!stderr.trim()) fail(new UserError('{0} failed.', command))
        else fail(new UserError(stderr.trim().split('\n').slice(0, 3).join('\n')))
      }
    )
  })
}

const git = (args: string[], options: RunOptions = {}) =>
  run('git', ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.quotePath=false', ...args], options)

const DIFF = ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--src-prefix=a/', '--dst-prefix=b/', '-M', '--submodule=short']

/** Where to read hidden lines back: the “new” side of the diff. */
export type NewSide =
  | { kind: 'disk'; root: string }
  | { kind: 'commit'; root: string; sha: string }
  | { kind: 'index'; root: string }
  | { kind: 'file'; path: string }
export type Loaded = { text: string; label: string | null; newSide: NewSide | null; root: string | null }

export async function repoRoot(dir: string): Promise<string | null> {
  try {
    return (await git(['rev-parse', '--show-toplevel'], { cwd: dir })).trim() || null
  } catch {
    return null
  }
}

async function sha(root: string, ref: string): Promise<string> {
  const name = ref.trim()
  if (!name || name.startsWith('-')) throw new UserError('Invalid ref: “{0}”.', name)
  try {
    return (await git(['rev-parse', '--verify', '--quiet', '--end-of-options', `${name}^{commit}`], { cwd: root })).trim()
  } catch {
    throw new UserError('Ref not found: “{0}”.', name)
  }
}

const emptyTree = async (root: string) => (await git(['hash-object', '-t', 'tree', '/dev/null'], { cwd: root })).trim()

/** Diff of the working tree, untracked files included, on a throwaway copy of the index. */
async function diskDiff(root: string, base: string[], signal?: AbortSignal): Promise<string> {
  const temp = await mkdtemp(join(tmpdir(), 'diff-viewer-'))
  try {
    const index = join(temp, 'index')
    const real = resolve(root, (await git(['rev-parse', '--git-path', 'index'], { cwd: root })).trim())
    await copyFile(real, index).catch((error) => {
      if (error.code !== 'ENOENT') throw error // new repository: no index yet
    })
    const options = { cwd: root, env: { GIT_INDEX_FILE: index }, signal }
    await git(['add', '--intent-to-add', '--ignore-errors', '--', '.'], { ...options, codes: [1] })
    return await git([...DIFF, ...base, '--'], options)
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

async function regularFile(root: string, input: string): Promise<string> {
  const path = resolve(root, input.trim().replace(/^~(?=\/|$)/, homedir()))
  const info = await stat(path).catch(() => null)
  if (!input.trim() || !info?.isFile()) throw new UserError('File not found: “{0}”.', input.trim())
  return path
}

const GITHUB = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/(?:pull\/(\d+)|commit\/([0-9a-f]{7,40}))(?:[/?#].*)?$/

export async function load(dir: string, source: Source, signal?: AbortSignal): Promise<Loaded> {
  if (source.kind === 'github') {
    const match = GITHUB.exec(source.url.trim())
    const [, owner, repo, pull, commit] = match ?? []
    if (!owner || !repo || /^\.+$/.test(owner) || /^\.+$/.test(repo)) {
      throw new UserError('Expected an address like https://github.com/<owner>/<repo>/pull/<number> or /commit/<sha>.')
    }
    const path = `repos/${owner}/${repo}/${pull ? `pulls/${pull}` : `commits/${commit}`}`
    const text = await run('gh', ['api', '--hostname', 'github.com', '-H', 'Accept: application/vnd.github.diff', path], { signal }).catch((error) => {
      if (!/HTTP 406/.test(error.message)) throw error
      throw new UserError('GitHub refuses diffs this large (300 files at most).\nFetch the branch, then compare it in the local repository.')
    })
    return { text, label: `${owner}/${repo} ${pull ? `PR ${pull}` : commit!.slice(0, 8)}`, newSide: null, root: null }
  }
  const root = await repoRoot(dir)
  if (source.kind === 'files') {
    const left = await regularFile(root ?? dir, source.left)
    const right = await regularFile(root ?? dir, source.right)
    const text = await git([...DIFF, '--no-index', '--', left, right], { cwd: dir, codes: [1], signal })
    return { text, label: `${basename(left)} → ${basename(right)}`, newSide: { kind: 'file', path: right }, root: null }
  }
  if (!root) throw new UserError('This workspace is not a Git repository.')
  const head = await sha(root, 'HEAD').catch(() => null)
  const disk: NewSide = { kind: 'disk', root }
  switch (source.kind) {
    case 'worktree':
      return { text: await diskDiff(root, [head ?? (await emptyTree(root))], signal), label: null, newSide: disk, root }
    case 'unstaged':
      return { text: await diskDiff(root, [], signal), label: null, newSide: disk, root }
    case 'staged':
      return {
        text: await git([...DIFF, '--cached', '--'], { cwd: root, signal }),
        label: null, newSide: { kind: 'index', root }, root
      }
    case 'commit': {
      const commit = await sha(root, source.ref)
      const parent = await sha(root, `${commit}^1`).catch(() => emptyTree(root))
      return {
        text: await git([...DIFF, parent, commit, '--'], { cwd: root, signal }),
        label: `Commit ${commit.slice(0, 8)}`, newSide: { kind: 'commit', root, sha: commit }, root: null
      }
    }
    case 'range': {
      let base = await sha(root, source.base)
      const target = source.head.trim() ? await sha(root, source.head) : null
      if (source.mergeBase) {
        base = (await git(['merge-base', base, target ?? 'HEAD'], { cwd: root }).catch(() => {
          throw new UserError('These two refs have no common ancestor.')
        })).trim()
      }
      if (!target) return { text: await diskDiff(root, [base], signal), label: null, newSide: disk, root }
      return {
        text: await git([...DIFF, base, target, '--'], { cwd: root, signal }),
        label: null, newSide: { kind: 'commit', root, sha: target }, root
      }
    }
  }
}

export async function readLines(side: NewSide, path: string, signal?: AbortSignal): Promise<string[]> {
  let text: string
  if (side.kind === 'disk' || side.kind === 'file') {
    let file = side.kind === 'file' ? side.path : join(side.root, path)
    if (side.kind === 'disk') {
      file = await realpath(file).catch(() => '')
      if (!file.startsWith((await realpath(side.root)) + sep)) throw new UserError('This file is outside the repository.')
    }
    const info = await stat(file).catch(() => null)
    if (!info?.isFile() || info.size > MAX_FILE) throw new UserError('This file is unreadable or too large.')
    text = await readFile(file, 'utf8')
  } else {
    text = await git(['cat-file', 'blob', `${side.kind === 'index' ? '' : side.sha}:${path}`], { cwd: side.root, signal })
  }
  const lines = text.split('\n')
  if (lines.at(-1) === '') lines.pop()
  return lines
}

export async function repoInfo(dir: string): Promise<RepoInfo> {
  const root = await repoRoot(dir)
  if (!root) return { ok: true, git: false, branch: '', defaultBase: '', refs: [], commits: [] }
  const read = (args: string[]) => git(args, { cwd: root }).then((out) => out.trim(), () => '')
  const [branch, origin, refs, log] = await Promise.all([
    read(['branch', '--show-current']),
    read(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']),
    read(['for-each-ref', '--format=%(refname:short)', '--sort=-committerdate', '--count=500', 'refs/heads', 'refs/remotes', 'refs/tags']),
    read(['log', '-n', '100', '--format=%H%x09%s'])
  ])
  const names = refs ? refs.split('\n') : []
  return {
    ok: true,
    git: true,
    branch,
    defaultBase: origin || (names.find((name) => name === 'main' || name === 'master') ?? ''),
    refs: names,
    commits: (log ? log.split('\n') : []).map((line) => {
      const [commit, ...subject] = line.split('\t')
      return { sha: commit!, subject: subject.join('\t').slice(0, 200) }
    })
  }
}

/** Folders to watch: the working tree and the Git folder (elsewhere for a linked worktree). */
export async function watchedDirs(root: string): Promise<{ root: string; gitDir: string }> {
  return { root, gitDir: resolve(root, (await git(['rev-parse', '--git-dir'], { cwd: root })).trim()) }
}

export async function excludeFile(root: string): Promise<string> {
  return resolve(root, (await git(['rev-parse', '--git-path', 'info/exclude'], { cwd: root })).trim())
}
