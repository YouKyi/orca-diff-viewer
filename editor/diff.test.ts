import { assert, test } from 'orca/testing'
import { buildRows, changedSpan, FILE, GAP, gapRange, LINE, NOTE, PAIR, parseDiff, search, SPACE, STRIDE, unquote } from './diff'

const git = `diff --git a/src/a.sql b/src/a.sql
index 1..2 100644
--- a/src/a.sql
+++ b/src/a.sql
@@ -10,4 +10,4 @@ SELECT
 ctx
--- ancien commentaire
+-- nouveau commentaire
 fin

diff --git a/vieux nom.txt b/nouveau nom.txt
similarity index 90%
rename from vieux nom.txt
rename to nouveau nom.txt
diff --git a/logo x.png b/logo x.png
new file mode 100644
index 0..1
Binary files /dev/null and b/logo x.png differ
diff --git "a/caf\\303\\251.txt" "b/caf\\303\\251.txt"
deleted file mode 100644
--- "a/caf\\303\\251.txt"
+++ /dev/null
@@ -1 +0,0 @@
-x
\\ No newline at end of file
`
const none = new Set<string>()
const kinds = (rows: { data: Int32Array; count: number }) =>
  Array.from({ length: rows.count }, (_, i) => rows.data[i * STRIDE])

test('files, statuses, counts and paths', () => {
  const { files } = parseDiff(git)
  assert.deepEqual(
    files.map((f) => [f.status, f.oldPath, f.path, f.binary, f.added, f.removed]),
    [
      ['M', 'src/a.sql', 'src/a.sql', false, 1, 1],
      ['D', 'café.txt', 'café.txt', false, 0, 1],
      ['A', 'logo x.png', 'logo x.png', true, 0, 0],
      ['R', 'vieux nom.txt', 'nouveau nom.txt', false, 0, 0]
    ]
  )
  assert.equal(unquote('"a\\tb"'), 'a\tb')
})

test('file tree order, folders first', () => {
  const paths = ['CHANGELOG.md', 't/a/README.md', 't/a/configs/x.conf', 't/a/template.json', 'a.md']
  const { files } = parseDiff(paths.map((p) => `--- a/${p}\n+++ b/${p}\n@@ -1 +1 @@\n-a\n+b\n`).join(''))
  assert.deepEqual(files.map((f) => f.path), ['t/a/configs/x.conf', 't/a/README.md', 't/a/template.json', 'a.md', 'CHANGELOG.md'])
})

test('a deleted “---” line stays in its hunk, an empty line is context', () => {
  const [file] = parseDiff(git).files
  assert.equal(file!.hunks.length, 1)
  assert.equal(file!.hunks[0]!.end - file!.hunks[0]!.start, 5)
})

test('diff without Git headers, CRLF, dates and format-patch preamble', () => {
  const { files } = parseDiff('From abc\r\nSubject: x\r\n\r\n--- old/f.c\t2024-01-01\r\n+++ new/f.c\t2024-01-02\r\n@@ -1 +1 @@\r\n-a\r\n+b\r\n-- \r\n2.4\r\n')
  assert.deepEqual(files.map((f) => [f.oldPath, f.path, f.added, f.removed]), [['old/f.c', 'new/f.c', 1, 1]])
})

test('empty text, unrelated text and truncated hunk', () => {
  assert.equal(parseDiff('').files.length, 0)
  assert.equal(parseDiff('bonjour\n@@ -1 +1 @@\n').files.length, 0)
  const { files } = parseDiff('--- a/x\n+++ b/x\n@@ -1,9 +1,9 @@\n a\n+b')
  assert.deepEqual([files[0]!.added, files[0]!.hunks[0]!.end], [1, 5])
})

test('combined merge diff', () => {
  const { files } = parseDiff('diff --cc x\nindex 1,2..3\n--- a/x\n+++ b/x\n@@@ -1,2 -1,2 +1,3 @@@\n  a\n +b\n+ c\n--d\n')
  assert.deepEqual([files.length, files[0]!.added, files[0]!.removed, files[0]!.hunks[0]!.columns], [1, 2, 1, 2])
})

test('unified and side by side rows, with numbers', () => {
  const diff = parseDiff(git)
  const unified = buildRows(diff, { split: false, collapsed: none, expandable: true })
  assert.deepEqual(kinds(unified), [FILE, SPACE, GAP, LINE, LINE, LINE, LINE, LINE, GAP, FILE, SPACE, LINE, NOTE, FILE, SPACE, NOTE, FILE, SPACE, NOTE])
  const split = buildRows(diff, { split: true, collapsed: none, expandable: true })
  assert.deepEqual(kinds(split).slice(0, 8), [FILE, SPACE, GAP, PAIR, PAIR, PAIR, PAIR, GAP])
  assert.deepEqual([...split.data.slice(4 * STRIDE + 4, 5 * STRIDE)], [11, 11])
  assert.deepEqual(kinds(buildRows(diff, { split: false, collapsed: none, expandable: false })).slice(7, 9), [LINE, FILE])
  const folded = buildRows(diff, { split: true, collapsed: new Set(['src/a.sql']), expandable: false, shown: (f) => f.status === 'M' })
  assert.deepEqual(kinds(folded), [FILE, SPACE])
})

test('expanding hidden ranges', () => {
  const diff = parseDiff('--- a/x\n+++ b/x\n@@ -5,0 +6 @@\n+n\n@@ -10 +11 @@\n-a\n+b\n')
  const file = diff.files[0]!
  assert.deepEqual([gapRange(file, 0), gapRange(file, 1)], [{ from: 1, to: 5 }, { from: 7, to: 10 }])
  assert.equal(gapRange(file, 2)!.from, 12)
  const start = diff.lines.push(' l4', ' l5') - 2
  file.expanded.set(0, { start, count: 2 })
  const rows = buildRows(diff, { split: false, collapsed: none, expandable: true })
  assert.deepEqual([...rows.data.slice(2 * STRIDE, 4 * STRIDE)], [GAP, 0, 0, 3, 0, 0, LINE, 0, start, -1, 4, 4])
  file.total = 11
  assert.equal(gapRange(file, 2), null)
})

test('changed words and search', () => {
  assert.deepEqual(changedSpan('const a = 1', 'const a = 25'), [10, 11, 12])
  assert.equal(changedSpan('foo', 'zzzzzzzz'), null)
  const diff = parseDiff(git)
  assert.deepEqual(search(diff, 'COMMENTAIRE', () => true).map((hit) => hit.file), [0, 0])
  assert.deepEqual(search(diff, 'commentaire', (f) => f.status === 'D'), [])
})
