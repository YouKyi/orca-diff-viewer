// Parses a unified diff and builds the rows to display. No access to the DOM or to Orca.

export type Hunk = {
  /** Text after the second @@, usually the enclosing function. */
  title: string
  oldStart: number
  oldCount: number
  newStart: number
  newCount: number
  /** Lines of the hunk in `Diff.lines`, prefix included: [start, end). */
  start: number
  end: number
  /** Combined diff (merge): number of prefix columns; 1 otherwise. */
  columns: number
}
export type Status = 'A' | 'M' | 'D' | 'R'
export type DiffFile = {
  oldPath: string
  path: string
  status: Status
  binary: boolean
  mode: string
  added: number
  removed: number
  hunks: Hunk[]
  /** Hidden lines already expanded, by gap (i = before hunk i). */
  expanded: Map<number, { start: number; count: number }>
  /** Total number of lines on the new side, known after a first expansion. */
  total?: number
}
export type Diff = { lines: string[]; files: DiffFile[] }

const HUNK = /^(@@+) -(\d+)(?:,(\d+))? (?:-\d+(?:,\d+)? )*\+(\d+)(?:,(\d+))? @@+ ?(.*)$/
const ESCAPES: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 }

/** Path quoted the way Git does: "caf\303\251" → café. */
export function unquote(path: string): string {
  if (!path.startsWith('"') || !path.endsWith('"') || path.length < 2) return path
  const bytes: number[] = []
  const encoder = new TextEncoder()
  for (const part of path.slice(1, -1).match(/\\[0-7]{3}|\\.|[^\\]+/gs) ?? []) {
    if (part[0] !== '\\') bytes.push(...encoder.encode(part))
    else if (part.length === 4) bytes.push(parseInt(part.slice(1), 8))
    else bytes.push(ESCAPES[part[1]!] ?? part.charCodeAt(1))
  }
  return new TextDecoder().decode(new Uint8Array(bytes))
}

function headerPath(raw: string): string {
  // `diff -u` adds a date after a tab; Git adds a lone tab when the name contains a space.
  const path = unquote(raw.replace(/\r$/, '').replace(/\t.*$/, ''))
  return path === '/dev/null' ? '' : path
}

const strip = (path: string) => path.replace(/^[abciow]\//, '')

/** `a/x b/x` without ---/+++ (binary, mode change): both halves carry the same name. */
function gitHeaderPaths(rest: string): [string, string] {
  const quoted = rest.match(/^("(?:\\.|[^"\\])*"|\S+) ("(?:\\.|[^"\\])*"|\S+)$/)
  if (quoted) return [strip(unquote(quoted[1]!)), strip(unquote(quoted[2]!))]
  const half = (rest.length - 1) / 2
  return [strip(rest.slice(0, half)), strip(rest.slice(half + 1))]
}

/** File tree order, folders first, so the list and the diff scroll the same way. */
function byTree({ path: a }: DiffFile, { path: b }: DiffFile): number {
  const [x, y] = [a.split('/'), b.split('/')]
  let i = 0
  while (i < x.length - 1 && i < y.length - 1 && x[i] === y[i]) i++
  return Number(i === x.length - 1) - Number(i === y.length - 1) || x[i]!.localeCompare(y[i]!)
}

export function parseDiff(text: string): Diff {
  const lines = text.split('\n')
  if (lines.at(-1) === '') lines.pop()
  const files: DiffFile[] = []
  let file: DiffFile | undefined
  /** True between `diff --git` and the first hunk: ---/+++ then describe the current file. */
  let inHeader = false

  const open = (oldPath: string, path: string): DiffFile => {
    file = {
      oldPath, path, status: 'M', binary: false, mode: '', added: 0, removed: 0, hunks: [], expanded: new Map()
    }
    files.push(file)
    return file
  }

  let i = 0
  while (i < lines.length) {
    const line = lines[i]!
    const hunk = file && line.startsWith('@@') ? HUNK.exec(line.replace(/\r$/, '')) : null
    if (file && hunk) {
      inHeader = false
      i = readHunk(lines, i + 1, file, hunk)
      continue
    }
    if (line.startsWith('diff --git ')) {
      open(...gitHeaderPaths(line.slice(11).replace(/\r$/, '')))
      inHeader = true
    } else if (/^diff --(cc|combined) /.test(line)) {
      const path = unquote(line.replace(/^diff --\w+ /, '').replace(/\r$/, ''))
      open(path, path)
      inHeader = true
    } else if (line.startsWith('--- ') && lines[i + 1]?.startsWith('+++ ')) {
      const oldRaw = headerPath(line.slice(4))
      const newRaw = headerPath(lines[i + 1]!.slice(4))
      const git = inHeader && file ? file : open('', '')
      const prefixed = [oldRaw, newRaw].every((path) => !path || /^[abciow]\//.test(path))
      const oldPath = prefixed ? strip(oldRaw) : oldRaw
      const path = prefixed ? strip(newRaw) : newRaw
      git.oldPath = oldPath || path
      git.path = path || oldPath
      if (!oldRaw) git.status = 'A'
      else if (!newRaw) git.status = 'D'
      i++
    } else if (inHeader && file) {
      const value = line.replace(/\r$/, '')
      if (value.startsWith('new file mode ')) file.status = 'A'
      else if (value.startsWith('deleted file mode ')) file.status = 'D'
      else if (/^(rename|copy) from /.test(value)) {
        file.oldPath = unquote(value.replace(/^\w+ from /, ''))
        file.status = 'R'
      } else if (/^(rename|copy) to /.test(value)) file.path = unquote(value.replace(/^\w+ to /, ''))
      else if (value.startsWith('old mode ')) file.mode = value.slice(9)
      else if (value.startsWith('new mode ')) file.mode += ` → ${value.slice(9)}`
      else if (value.startsWith('Binary files ') || value === 'GIT binary patch') file.binary = true
    }
    i++
  }
  return { lines, files: files.sort(byTree) }
}

/** Reads the lines announced by the header: there, `--- x` is a deletion, not a file. */
function readHunk(lines: string[], start: number, file: DiffFile, match: RegExpExecArray): number {
  const columns = match[1]!.length - 1
  const oldCount = Number(match[3] ?? 1)
  const newCount = Number(match[5] ?? 1)
  let [oldLeft, newLeft] = [oldCount, newCount]
  let i = start
  if (columns > 1) {
    // Combined diff: the counts depend on the parent, so read up to the next header.
    while (i < lines.length && !/^(@@@|diff --)/.test(lines[i]!)) {
      const kind = lineKind(lines[i]!, columns)
      if (kind === '+') file.added++
      else if (kind === '-') file.removed++
      i++
    }
  } else {
    while (i < lines.length && (oldLeft > 0 || newLeft > 0 || lines[i]!.startsWith('\\'))) {
      const first = lines[i]![0]
      if (first === '+') { file.added++; newLeft-- }
      else if (first === '-') { file.removed++; oldLeft-- }
      else if (first === ' ' || first === undefined || first === '\r') { oldLeft--; newLeft-- }
      else if (first !== '\\') break // truncated hunk
      i++
    }
  }
  file.hunks.push({
    title: match[6]!,
    // An empty side names the previous line: move to the first line concerned.
    oldStart: Number(match[2]) + (oldCount === 0 ? 1 : 0),
    oldCount,
    newStart: Number(match[4]) + (newCount === 0 ? 1 : 0),
    newCount,
    start,
    end: i,
    columns
  })
  return i
}

export function lineKind(line: string, columns = 1): '+' | '-' | ' ' | '\\' {
  if (line[0] === '\\') return '\\'
  const prefix = line.slice(0, columns)
  return prefix.includes('+') ? '+' : prefix.includes('-') ? '-' : ' '
}

/** Hidden range before hunk `gap` (or after the last one), in lines of the new file. */
export function gapRange(file: DiffFile, gap: number): { from: number; to: number } | null {
  if (file.status === 'A' || file.status === 'D' || file.hunks.some((hunk) => hunk.columns > 1)) return null
  const before = file.hunks[gap - 1]
  const after = file.hunks[gap]
  const from = before ? before.newStart + before.newCount : 1
  const to = after ? after.newStart - 1 : (file.total ?? Infinity)
  return to >= from ? { from, to } : null
}

/** SPACE: second row of a file header, which is two rows tall. */
export const FILE = 0, GAP = 1, LINE = 2, PAIR = 3, NOTE = 4, SPACE = 5
/** A row takes STRIDE integers: kind, file, a, b, old number, new number.
 *  LINE: a = line, b = paired line or -1. PAIR: a = left, b = right, -1 if empty.
 *  GAP: a = gap, b = lines still hidden (-1: unknown). NOTE: a = line, or -1. */
export const STRIDE = 6
export type Rows = { data: Int32Array; count: number; fileRow: Map<number, number> }

export function buildRows(
  diff: Diff,
  options: {
    split: boolean
    collapsed: ReadonlySet<string>
    /** Also offer the rest of the file, after the last hunk. */
    expandable: boolean
    shown?: (file: DiffFile) => boolean
  }
): Rows {
  let data = new Int32Array(4096 * STRIDE)
  let count = 0
  const fileRow = new Map<number, number>()
  const push = (kind: number, file: number, a: number, b: number, oldNo = 0, newNo = 0) => {
    const at = count++ * STRIDE
    if (at + STRIDE > data.length) {
      const bigger = new Int32Array(data.length * 2)
      bigger.set(data)
      data = bigger
    }
    data[at] = kind; data[at + 1] = file; data[at + 2] = a; data[at + 3] = b
    data[at + 4] = oldNo; data[at + 5] = newNo
  }
  const context = (f: number, line: number, oldNo: number, newNo: number) =>
    options.split ? push(PAIR, f, line, line, oldNo, newNo) : push(LINE, f, line, -1, oldNo, newNo)

  const gap = (f: number, file: DiffFile, index: number) => {
    const range = gapRange(file, index)
    const after = file.hunks[index]
    const before = file.hunks[index - 1]
    if (!range) {
      if (after && index > 0) push(GAP, f, index, 0)
      return
    }
    const open = file.expanded.get(index)
    const shown = open?.count ?? 0
    const hidden = range.to === Infinity ? -1 : range.to - range.from + 1 - shown
    // Old/new shift, constant within a range without changes.
    const shift = after
      ? after.oldStart - after.newStart
      : before!.oldStart + before!.oldCount - before!.newStart - before!.newCount
    const first = index === 0 ? range.to - shown + 1 : range.from
    const lines = () => {
      for (let n = 0; n < shown; n++) context(f, open!.start + n, first + n + shift, first + n)
    }
    // Before the first hunk, expand upwards; elsewhere, downwards.
    if (index > 0) lines()
    if (hidden > 0 || (hidden < 0 && options.expandable)) push(GAP, f, index, hidden)
    if (index === 0) lines()
  }

  diff.files.forEach((file, f) => {
    if (options.shown && !options.shown(file)) return
    fileRow.set(f, count)
    push(FILE, f, 0, 0)
    push(SPACE, f, 0, 0)
    if (options.collapsed.has(file.path)) return
    if (file.hunks.length === 0) {
      push(NOTE, f, -1, 0)
      return
    }
    file.hunks.forEach((hunk, h) => {
      gap(f, file, h)
      let oldNo = hunk.oldStart
      let newNo = hunk.newStart
      let i = hunk.start
      while (i < hunk.end) {
        const kind = lineKind(diff.lines[i]!, hunk.columns)
        if (kind === '\\') push(NOTE, f, i++, 0)
        else if (kind === ' ') context(f, i++, oldNo++, newNo++)
        else if (hunk.columns > 1) {
          if (options.split) push(PAIR, f, kind === '-' ? i : -1, kind === '+' ? i : -1, 0, kind === '+' ? newNo++ : 0)
          else push(LINE, f, i, -1, 0, kind === '+' ? newNo++ : 0)
          i++
        } else {
          const removed: number[] = []
          const added: number[] = []
          const notes: number[] = []
          for (; i < hunk.end; i++) {
            const next = lineKind(diff.lines[i]!)
            if (next === ' ' || (next === '-' && added.length > 0)) break
            ;(next === '-' ? removed : next === '+' ? added : notes).push(i)
          }
          if (options.split) {
            for (let n = 0; n < Math.max(removed.length, added.length); n++) {
              const [left, right] = [removed[n] ?? -1, added[n] ?? -1]
              push(PAIR, f, left, right, left < 0 ? 0 : oldNo++, right < 0 ? 0 : newNo++)
            }
          } else {
            const paired = removed.length === added.length
            removed.forEach((line, n) => push(LINE, f, line, paired ? added[n]! : -1, oldNo++, 0))
            added.forEach((line, n) => push(LINE, f, line, paired ? removed[n]! : -1, 0, newNo++))
          }
          for (const line of notes) push(NOTE, f, line, 0)
        }
      }
    })
    gap(f, file, file.hunks.length)
  })
  return { data, count, fileRow }
}

/** Changed part of two paired lines: [start, end in a, end in b], or null if almost everything changes. */
export function changedSpan(a: string, b: string): [number, number, number] | null {
  const max = Math.min(a.length, b.length)
  let start = 0
  while (start < max && a[start] === b[start]) start++
  let end = 0
  while (end < max - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++
  const kept = a.slice(0, start).trim().length + a.slice(a.length - end).trim().length
  if (kept * 4 < Math.max(a.trim().length, b.trim().length)) return null
  return [start, a.length - end, b.length - end]
}

/** Lines containing `query` (ignoring case), with their file. */
export function search(diff: Diff, query: string, shown: (file: DiffFile) => boolean): { file: number; line: number }[] {
  const needle = query.toLowerCase()
  const hits: { file: number; line: number }[] = []
  if (!needle) return hits
  diff.files.forEach((file, f) => {
    if (!shown(file)) return
    for (const hunk of file.hunks) {
      for (let i = hunk.start; i < hunk.end; i++) {
        const line = diff.lines[i]!
        if (line[0] !== '\\' && line.toLowerCase().indexOf(needle, hunk.columns) >= 0) hits.push({ file: f, line: i })
      }
    }
  })
  return hits
}
