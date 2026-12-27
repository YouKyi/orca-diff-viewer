import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, beforeEach, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import { parseDiff } from '../editor/diff'
import type { Source } from '../shared/protocol'
import * as main from './main'

let dir: string
let worker: TestWorker
const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8', stdio: 'pipe' })
const write = (name: string, text: string) => writeFileSync(join(dir, name), text)
const numbered = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}\n`).join('')

beforeEach(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'diff-viewer-test-')))
  git('init', '-q', '-b', 'main')
  worker = await mountWorker(main, {
    host: mockHost({
      results: {
        'workspace.readContext': { workspaceId: 'w', branch: 'main', displayName: 'w', terminals: [] },
        'workspace.list': {
          workspaces: [
            { id: 'w', kind: 'worktree', name: 'w', path: dir, branch: 'main', hostId: 'local' },
            { id: 'ssh', kind: 'worktree', name: 's', path: dir, branch: 'main', hostId: 'ssh:x' }
          ],
          truncated: false
        },
        'editor.open': { opened: true }
      }
    })
  })
})
afterEach(async () => {
  await worker.deactivate()
  rmSync(dir, { recursive: true, force: true })
})

async function open(source: Source, workspaceId = 'w') {
  const opened = await worker.request('diff.open', { workspaceId, source })
  if (!opened.ok) return { error: opened.error, files: [], text: '', id: '' }
  let text = ''
  while (text.length < opened.size) {
    const chunk = await worker.request('diff.chunk', { id: opened.id, offset: text.length })
    if (!chunk.ok) throw new Error(chunk.error)
    text += chunk.text
  }
  const files = parseDiff(text).files.map((file) => `${file.status} ${file.path} +${file.added} -${file.removed}`)
  return { error: '', files, text, id: opened.id }
}

test('no commit yet, untracked files, real index untouched', async () => {
  write('é t.txt', 'a\nb\n')
  assert.deepEqual((await open({ kind: 'worktree' })).files, ['A é t.txt +2 -0'])
  assert.equal(git('status', '--porcelain').trim().startsWith('??'), true)
})

test('all, unstaged, staged, commit and range', async () => {
  write('a', 'one\n')
  git('add', '.')
  git('commit', '-qm', 'one')
  git('switch', '-qc', 'topic')
  write('a', 'two\n')
  git('commit', '-qam', 'two')
  write('b', 'b\n')
  git('add', 'b')
  write('c', 'c\n')
  assert.deepEqual((await open({ kind: 'worktree' })).files, ['A b +1 -0', 'A c +1 -0'])
  assert.deepEqual((await open({ kind: 'unstaged' })).files, ['A c +1 -0'])
  assert.deepEqual((await open({ kind: 'staged' })).files, ['A b +1 -0'])
  assert.deepEqual((await open({ kind: 'commit', ref: 'main' })).files, ['A a +1 -0'])
  assert.deepEqual((await open({ kind: 'range', base: 'main', head: 'topic', mergeBase: true })).files, ['M a +1 -1'])
  assert.deepEqual((await open({ kind: 'range', base: 'main', head: '', mergeBase: true })).files, ['M a +1 -1', 'A b +1 -0', 'A c +1 -0'])
  const info = await worker.request('repo.info', { workspaceId: 'w' })
  assert.ok(info.ok && info.branch === 'topic' && info.defaultBase === 'main' && info.commits.length === 2)
})

test('two files, and refused inputs', async () => {
  write('a', 'one\n')
  write('b', 'two\n')
  assert.equal((await open({ kind: 'files', left: 'a', right: 'b' })).files.length, 1)
  assert.match((await open({ kind: 'files', left: 'a', right: 'nothing' })).error, /not found/)
  assert.match((await open({ kind: 'files', left: '/dev/zero', right: 'a' })).error, /not found/)
  assert.match((await open({ kind: 'commit', ref: '--output=x' })).error, /Invalid ref/)
  assert.match((await open({ kind: 'commit', ref: 'nothing' })).error, /not found/)
  assert.match((await open({ kind: 'github', url: 'https://github.com/../x/pull/1' })).error, /address/)
  assert.match((await open({ kind: 'github', url: 'https://example.com/a/b/pull/1' })).error, /address/)
  assert.match((await open({ kind: 'worktree' }, 'ssh')).error, /Remote/)
  assert.match((await open({ kind: 'worktree' }, 'other')).error, /Workspace/)
})

test('a large diff cut into chunks comes back identical', async () => {
  const text = 'é😀"\\\u0001'.repeat(60).concat('\n').repeat(6000)
  write('large', text)
  const { text: diff } = await open({ kind: 'worktree' })
  assert.equal(diff.split('\n').filter((line) => line.startsWith('+é')).map((line) => `${line.slice(1)}\n`).join(''), text)
})

test('hidden lines, never outside the repository', async () => {
  write('a', numbered(50))
  git('add', '.')
  git('commit', '-qm', 'one')
  write('a', numbered(50).replace('line 25', 'line X'))
  symlinkSync('/etc/hosts', join(dir, 'link'))
  const { id } = await open({ kind: 'worktree' })
  assert.deepEqual(await worker.request('diff.lines', { id, path: 'a', from: 2, to: 3 }), { ok: true, lines: ['line 2', 'line 3'], total: 50 })
  for (const path of ['../../etc/hosts', 'link']) {
    const refused = await worker.request('diff.lines', { id, path, from: 1, to: 3 })
    assert.equal(refused.ok, false)
  }
})

test('the command writes a file ignored by Git and refuses a link', async () => {
  assert.equal(await worker.command('open'), undefined)
  await worker.command('open')
  assert.equal(git('status', '--porcelain'), '')
  assert.equal(readFileSync(join(dir, '.git/info/exclude'), 'utf8').match(/\.diff-viewer/g)!.length, 1)
  assert.deepEqual(worker.host.callsOf('editor.open')[0], { workspaceId: 'w', path: '.diff-viewer/Diff.diffview' })
  rmSync(join(dir, '.diff-viewer'), { recursive: true })
  mkdirSync(join(dir, 'target'))
  symlinkSync(join(dir, 'target'), join(dir, '.diff-viewer'))
  assert.match(String(await worker.command('open')), /^\.diff-viewer\/Diff\.diffview already exists/)
  assert.equal(existsSync(join(dir, 'target/Diff.diffview')), false)
  assert.deepEqual(worker.refusals, [])
})

test('a change is reported once', async () => {
  write('a', '1\n')
  await open({ kind: 'worktree' })
  await new Promise((done) => setTimeout(done, 300))
  write('a', '2\n')
  for (let n = 0; n < 40 && worker.posts.length === 0; n++) await new Promise((done) => setTimeout(done, 100))
  assert.deepEqual(worker.posts.map((post) => post.event), ['repo.changed'])
})
