// Worker: “open” command, editor handlers and repository watching.
import { createHash } from 'node:crypto'
import { type FSWatcher, watch } from 'node:fs'
import { appendFile, lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, sep } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import type { Failure } from '../shared/protocol'
import { excludeFile, load, type NewSide, readLines, repoInfo, repoRoot, UserError, watchedDirs } from './git'

const FOLDER = '.diff-viewer'
const FILE = 'Diff.diffview'
/** Margin under an answer's 1 MiB limit, measured once encoded as JSON. */
const MAX_ANSWER = 900_000
const KEPT = 6

const encoded = (value: unknown) => Buffer.byteLength(JSON.stringify(value))

/** Largest piece of `text` that fits in an answer. */
export function chunkAt(text: string, offset: number): string {
  let size = 600_000
  let piece = text.slice(offset, offset + size)
  while (encoded(piece) > MAX_ANSWER) piece = text.slice(offset, offset + (size = Math.floor(size / 2)))
  return piece
}

export default function activate(orca: OrcaWorkerApi): void {
  const diffs = new Map<string, { text: string; newSide: NewSide | null }>()
  const watchers = new Map<string, () => void>()

  const answer = async <T>(work: () => Promise<T>): Promise<T | Failure> => {
    try {
      return await work()
    } catch (error) {
      if (!(error instanceof UserError)) orca.log(String((error as Error)?.stack ?? error))
      const known = error instanceof UserError ? error : new UserError('Internal error, see “orca plugin logs”.')
      return { ok: false, error: known.template, values: known.values }
    }
  }

  const workspace = async (id: string) => {
    const { workspaces } = await orca.host.call('workspace.list')
    const found = workspaces.find((candidate) => candidate.id === id)
    if (!found) throw new UserError('Workspace not found: open the diff again from the status bar.')
    if (found.hostId && found.hostId !== 'local') throw new UserError('Remote workspaces are not supported.')
    return found
  }

  /** Notifies once, then stops: the editor arms it again by reloading, so nothing keeps running without a reader. */
  const arm = async (root: string) => {
    if (watchers.has(root)) return
    const dirs = await watchedDirs(root)
    const open: FSWatcher[] = []
    let timer: ReturnType<typeof setTimeout> | undefined
    const stop = () => {
      clearTimeout(timer)
      open.forEach((watcher) => watcher.close())
      watchers.delete(root)
    }
    const touch = () => {
      timer ??= setTimeout(() => {
        stop()
        orca.panels.post('repo.changed', { root })
      }, 600)
    }
    const listen = (dir: string, recursive: boolean, relevant: (name: string) => boolean) => {
      try {
        const watcher = watch(dir, { recursive, persistent: false }, (_event, name) => {
          if (!name || relevant(name.toString())) touch()
        })
        watcher.on('error', stop)
        open.push(watcher)
      } catch (error) {
        orca.log(`cannot watch: ${String(error)}`)
      }
    }
    if (watchers.size >= KEPT) watchers.values().next().value?.()
    watchers.set(root, stop)
    listen(dirs.root, true, (name) => !/^(\.git|\.diff-viewer)$/.test(name.split(sep)[0]!))
    listen(dirs.gitDir, false, (name) => name === 'index' || name === 'HEAD')
  }

  orca.panels.handle('repo.info', ({ workspaceId }) => answer(async () => repoInfo((await workspace(workspaceId)).path)))

  orca.panels.handle('diff.open', ({ workspaceId, source, known }, { signal }) =>
    answer(async () => {
      const { path } = await workspace(workspaceId)
      // Before reading, so that a change made during the diff is reported.
      const root = source.kind === 'files' || source.kind === 'github' || source.kind === 'commit' ? null : await repoRoot(path)
      if (root) await arm(root)
      const loaded = await load(path, source, signal)
      const id = createHash('sha256').update(loaded.label ?? '').update('\0').update(loaded.text).digest('hex')
      diffs.delete(id)
      diffs.set(id, loaded)
      if (diffs.size > KEPT) diffs.delete(diffs.keys().next().value!)
      return {
        ok: true as const, id, size: loaded.text.length, label: loaded.label, root: loaded.root,
        expandable: loaded.newSide !== null, unchanged: id === known
      }
    })
  )

  const held = (id: string) => {
    const diff = diffs.get(id)
    if (!diff) throw new UserError('This diff is no longer in memory: refresh it.')
    return diff
  }

  orca.panels.handle('diff.chunk', ({ id, offset }) =>
    answer(async () => {
      const text = chunkAt(held(id).text, offset)
      return { ok: true as const, text, next: offset + text.length }
    })
  )

  orca.panels.handle('diff.lines', ({ id, path, from, to }, { signal }) =>
    answer(async () => {
      const { newSide } = held(id)
      if (!newSide) throw new UserError('No context available for this source.')
      const all = await readLines(newSide, path, signal)
      let lines = all.slice(from - 1, to)
      while (lines.length > 1 && encoded(lines) > MAX_ANSWER) lines = lines.slice(0, lines.length >> 1)
      return { ok: true as const, lines, total: all.length }
    })
  )

  orca.commands.register('open', async () => {
    const result = await answer(async () => {
      const current = await orca.host.call('workspace.readContext')
      if (!current?.workspaceId) throw new UserError('Open a workspace first.')
      const { id, path } = await workspace(current.workspaceId)
      await writeStub(path, JSON.stringify({ diffViewer: 1, workspaceId: id }))
      await orca.host.call('editor.open', { workspaceId: id, path: `${FOLDER}/${FILE}` })
      return null
    })
    return result ? new UserError(result.error, ...(result.values ?? [])).message : undefined
  })
}

/** Orca only opens an editor on a file: write one, ignored by Git. */
export async function writeStub(dir: string, content: string): Promise<void> {
  const folder = join(dir, FOLDER)
  const file = join(folder, FILE)
  await mkdir(folder).catch((error) => {
    if (error.code !== 'EEXIST') throw error
  })
  const existing = await lstat(file).catch(() => null)
  if (!(await lstat(folder)).isDirectory() || (existing && !existing.isFile())) {
    throw new UserError('{0} already exists in another form (a link?): delete it.', `${FOLDER}/${FILE}`)
  }
  if (!existing || (await readFile(file, 'utf8')) !== content) await writeFile(file, content)

  const root = await repoRoot(dir)
  if (!root) return
  const exclude = await excludeFile(root)
  const rules = await readFile(exclude, 'utf8').catch(() => '')
  if (rules.split('\n').includes(`${FOLDER}/`)) return
  await mkdir(dirname(exclude), { recursive: true })
  await appendFile(exclude, `${rules && !rules.endsWith('\n') ? '\n' : ''}${FOLDER}/\n`)
}
