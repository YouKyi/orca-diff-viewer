import type { Failure, RepoInfo, Source } from '../shared/protocol'
import {
  buildRows, changedSpan, type Diff, type DiffFile, FILE, GAP, gapRange, LINE, lineKind, NOTE, PAIR, parseDiff,
  type Rows, search, SPACE, STRIDE, type Status
} from './diff'
import { lens, spring } from './glass'
import { translator } from './i18n'
import { languageOf, type Token, tokenize } from './highlight'

const t = translator(orca.locale)
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
const el = (tag: string, className = '', text = '') => {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text) node.textContent = text
  return node
}
const button = (className: string, text: string, onClick: () => void) => {
  const node = el('button', className, text) as HTMLButtonElement
  node.type = 'button'
  node.onclick = onClick
  return node
}

const icon = (name: string) => {
  const node = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use')
  use.setAttribute('href', `#i-${name}`)
  node.append(use)
  return node
}
const calm = matchMedia('(prefers-reduced-motion: reduce)')
/** Too narrow for two columns: the file list goes over the diff. */
const narrow = matchMedia('(max-width: 720px)')

const OVERSCAN = 20
const EXPAND = 200
/** Beyond this, a line is cut on display (minified files). */
const MAX_LINE = 5000
const HIGHLIGHT_BLOCK = 1000
/** Maximum height of an element in Chromium, with a margin.
 *  Known limit: rows beyond it (about 1.5 million) cannot be reached; filtering files gets there. */
const MAX_HEIGHT = 30_000_000
const STATUS: Record<Status, string> = { A: t('Added'), M: t('Modified'), D: t('Deleted'), R: t('Renamed') }

const [scroll, rowsBox, hbar, message, picker] = [$('scroll'), $('rows'), $('hbar'), $('message'), $<HTMLDialogElement>('picker')]
const [queryInput, filterInput] = [$<HTMLInputElement>('query'), $<HTMLInputElement>('filter')]

let diff: Diff = { lines: [], files: [] }
let rows: Rows = { data: new Int32Array(0), count: 0, fileRow: new Map() }
/** Diff served by the worker; null for a .diff file opened directly. */
let served: { id: string; root: string | null; expandable: boolean } | null = null
let workspaceId: string | null = null
let source: Source = { kind: 'worktree' }
let split = false
const collapsed = new Set<string>()
const statuses = new Set<Status>()
let hits: { file: number; line: number }[] = []
let hit = -1
let H = 20
let charWidth = 7.3
let widest = 0
let generation = 0
const drawn = new Map<number, HTMLElement>()
let tokens = new Map<number, Token[]>()

const shown = (file: DiffFile) => {
  const text = filterInput.value.trim().toLowerCase()
  return (statuses.size === 0 || statuses.has(file.status)) && (!text || file.path.toLowerCase().includes(text) || file.oldPath.toLowerCase().includes(text))
}
const at = (row: number, field: number) => rows.data[row * STRIDE + field]!
const topRow = () => Math.min(rows.count - 1, Math.floor(scroll.scrollTop / H))

// ---------------------------------------------------------------- rows

function tokensOf(file: DiffFile, line: number): Token[] {
  const known = tokens.get(line)
  if (known) return known
  const language = languageOf(file.path)
  if (!language) return []
  const hunk = file.hunks.find((candidate) => line >= candidate.start && line < candidate.end)
  const open = hunk ? null : [...file.expanded.values()].find(({ start, count }) => line >= start && line < start + count)
  const [first, last] = hunk ? [hunk.start, hunk.end] : open ? [open.start, open.start + open.count] : [line, line + 1]
  const columns = hunk?.columns ?? 1
  const from = first + Math.floor((line - first) / HIGHLIGHT_BLOCK) * HIGHLIGHT_BLOCK
  const other = lineKind(diff.lines[line]!, columns) === '-' ? '+' : '-'
  const block: number[] = []
  for (let i = from; i < Math.min(last, from + HIGHLIGHT_BLOCK); i++) {
    const kind = lineKind(diff.lines[i]!, columns)
    if (kind !== other && kind !== '\\') block.push(i)
  }
  const result = tokenize(block.map((i) => (diff.lines[i]!.length > MAX_LINE ? '' : content(i, columns))), language)
  block.forEach((i, n) => tokens.set(i, result[n] ?? []))
  return tokens.get(line) ?? []
}

const content = (line: number, columns = 1) => diff.lines[line]!.slice(columns).replace(/\r$/, '')

function codeCell(file: DiffFile, line: number, partner: number): HTMLElement {
  const columns = file.hunks[0]?.columns ?? 1
  const full = content(line, columns)
  const text = full.slice(0, MAX_LINE)
  const cell = el('span', 'code')
  const inner = el('span')
  cell.append(inner)
  widest = Math.max(widest, text.length + (text.match(/\t/g)?.length ?? 0) * 3)

  const marks: [number, number, string][] = []
  if (partner >= 0 && partner !== line) {
    const span = changedSpan(text, content(partner, columns).slice(0, MAX_LINE))
    if (span && span[1] > span[0]) marks.push([span[0], span[1], 'word'])
  }
  const needle = queryInput.value.toLowerCase()
  if (needle) {
    const lower = text.toLowerCase()
    for (let i = lower.indexOf(needle); i >= 0; i = lower.indexOf(needle, i + needle.length)) marks.push([i, i + needle.length, 'hit'])
  }
  let offset = 0
  const spans = tokensOf(file, line).map(([length, name]) => [offset, (offset += length), name] as [number, number, string])
  const cuts = [...new Set([0, text.length, ...[...spans, ...marks].flatMap(([a, b]) => [a, b])])].filter((n) => n <= text.length).sort((a, b) => a - b)
  let token = 0
  for (let i = 0; i + 1 < cuts.length; i++) {
    const [a, b] = [cuts[i]!, cuts[i + 1]!]
    while (token < spans.length && spans[token]![1] <= a) token++
    const names = [spans[token]?.[2] ?? '', ...marks.filter((mark) => mark[0] <= a && mark[1] >= b).map((mark) => mark[2])].filter(Boolean)
    inner.append(names.length ? el('span', names.join(' '), text.slice(a, b)) : text.slice(a, b))
  }
  if (full.length > MAX_LINE) inner.append(` … ${t('({0} characters)', full.length)}`)
  return cell
}

function fileHeader(file: DiffFile): HTMLElement {
  const row = el('div', 'row file')
  const folded = collapsed.has(file.path)
  const caret = button('', '', () => {})
  caret.append(icon('down'))
  caret.setAttribute('aria-expanded', String(!folded))
  caret.setAttribute('aria-label', folded ? t('Expand {0}', file.path) : t('Collapse {0}', file.path))
  const path = el('span', 'path')
  const cut = file.path.lastIndexOf('/') + 1
  if (file.oldPath !== file.path) path.append(el('span', 'dir', `${file.oldPath} → `))
  path.append(el('span', 'dir', file.path.slice(0, cut)), el('b', '', file.path.slice(cut)))
  path.title = file.path
  row.append(caret, el('span', `badge ${file.status}`, file.status), path, el('span', 'grow'))
  if (file.mode) row.append(el('span', 'dir', file.mode))
  row.append(el('span', 'add', `+${file.added}`), el('span', 'del', `−${file.removed}`))
  row.onclick = () => toggleFile(file)
  return row
}

function buildRow(row: number): HTMLElement {
  const kind = at(row, 0)
  const file = diff.files[at(row, 1)]!
  const [a, b, oldNo, newNo] = [at(row, 2), at(row, 3), at(row, 4), at(row, 5)]
  let node: HTMLElement
  if (kind === FILE) node = fileHeader(file)
  else if (kind === GAP) {
    const title = file.hunks[a]?.title ?? ''
    const label = b < 0 ? t('Rest of the file') : b === 1 ? t('{0} hidden line', b) : b ? t('{0} hidden lines', b) : '⋯'
    const text = title ? `${label}   ${title}` : label
    node = served?.expandable && b !== 0 ? button('row gap', text, () => void expand(file, a)) : el('div', 'row gap', text)
  } else if (kind === SPACE) node = el('div', 'row')
  else if (kind === NOTE) {
    node = el('div', 'row note', a >= 0 ? t('No newline at end of file') : file.binary ? t('Binary file') : file.status === 'R' ? t('Renamed without changes') : t('No content changes'))
  } else if (kind === LINE) {
    const sign = lineKind(diff.lines[a]!, file.hunks[0]?.columns ?? 1)
    node = el('div', `row ${sign === '+' ? 'plus' : sign === '-' ? 'minus' : ''}`)
    node.append(el('span', 'no', oldNo ? String(oldNo) : ''), el('span', 'no', newNo ? String(newNo) : ''), el('span', 'sign', ` ${sign}`), codeCell(file, a, b))
  } else {
    node = el('div', 'row')
    const half = (line: number, number: number, partner: number, name: string, sign: string) => {
      const changed = a !== b
      const side = el('div', `half ${line < 0 ? 'void' : changed ? name : ''}`)
      if (line >= 0) side.append(el('span', 'no', number ? String(number) : ''), el('span', 'sign', changed ? ` ${sign}` : ''), codeCell(file, line, partner))
      return side
    }
    node.append(half(a, oldNo, b, 'minus', '-'), half(b, newNo, a, 'plus', '+'))
  }
  const target = hits[hit]?.line
  if (target !== undefined && ((kind === LINE && a === target) || (kind === PAIR && (a === target || b === target)))) node.classList.add('current')
  node.style.top = `${row * H}px`
  return node
}

/** Keeps only the visible rows in the page; those that stay do not move, nor does the selection. */
function draw(): void {
  const from = Math.max(0, Math.floor(scroll.scrollTop / H) - OVERSCAN)
  const to = Math.min(rows.count, Math.ceil((scroll.scrollTop + scroll.clientHeight) / H) + OVERSCAN)
  for (const [row, node] of drawn) {
    if (row < from || row >= to) {
      node.remove()
      drawn.delete(row)
    }
  }
  let next: HTMLElement | null = null
  for (let row = to - 1; row >= from; row--) {
    let node = drawn.get(row)
    if (!node) {
      node = buildRow(row)
      drawn.set(row, node)
      rowsBox.insertBefore(node, next)
    }
    next = node
  }
  ;(hbar.firstElementChild as HTMLElement).style.width = `${(widest + 4) * charWidth * (split ? 2 : 1) + 140}px`

  const top = topRow()
  const current = top >= 0 ? at(top, 1) : -1
  const start = rows.fileRow.get(current)
  drawSticky(start !== undefined && scroll.scrollTop > start * H ? diff.files[current]! : null, top)
  if (treeCurrent !== treeButtons.get(current)) {
    treeCurrent?.removeAttribute('aria-current')
    treeCurrent = treeButtons.get(current)
    treeCurrent?.setAttribute('aria-current', 'true')
    treeCurrent?.scrollIntoView({ block: 'nearest' })
    placeMarker(true)
  }
}

let stuck: DiffFile | null = null
function drawSticky(file: DiffFile | null, top: number): void {
  const sticky = $('sticky')
  if (file !== stuck) {
    stuck = file
    sticky.hidden = !file
    sticky.replaceChildren(...(file ? [fileHeader(file)] : []))
  }
  if (!file) return
  // The next header pushes this one up.
  let next = top
  while (next < Math.min(rows.count, top + 3) && diff.files[at(next, 1)] === file) next++
  const push = next < rows.count && next < top + 3 ? Math.min(0, next * H - scroll.scrollTop - 2 * H) : 0
  sticky.style.transform = push ? `translateY(${push}px)` : ''
}

/** Rows still visible glide to their new place, new ones appear. */
function glide(change: () => void): void {
  const key = (row: number) => [0, 1, 2, 3].map((field) => at(row, field)).join()
  const before = new Map([...drawn.keys()].map((row) => [key(row), row * H - scroll.scrollTop]))
  change()
  if (calm.matches) return
  const timing = { duration: 240, easing: 'cubic-bezier(.22, 1, .36, 1)' }
  for (const [row, node] of drawn) {
    const old = before.get(key(row))
    const delta = old === undefined ? 0 : old - (row * H - scroll.scrollTop)
    if (old === undefined) node.animate({ opacity: [0, 1] }, timing)
    else if (delta) node.animate({ transform: [`translateY(${delta}px)`, 'none'] }, timing)
  }
}

function rebuild(): void {
  stuck = null
  rows = buildRows(diff, { split, collapsed, expandable: served?.expandable ?? false, shown })
  rowsBox.style.height = `${Math.min(rows.count * H, MAX_HEIGHT)}px`
  repaint()
}
function repaint(): void {
  drawn.forEach((node) => node.remove())
  drawn.clear()
  draw()
}

/** Rebuilds while keeping the top file and line on screen. */
function rebuildInPlace(change: () => void): void {
  const top = topRow()
  const file = top >= 0 ? diff.files[at(top, 1)] : undefined
  const delta = file ? scroll.scrollTop - rows.fileRow.get(at(top, 1))! * H : 0
  change()
  rebuild()
  const f = file ? diff.files.findIndex((candidate) => candidate.path === file.path) : -1
  const start = rows.fileRow.get(f)
  if (start === undefined) return
  const end = rows.fileRow.get([...rows.fileRow.keys()].find((key) => key > f) ?? -1) ?? rows.count
  scroll.scrollTop = Math.min(start * H + delta, Math.max(start, end - 1) * H)
  draw()
}

function toggleFile(file: DiffFile): void {
  if (!collapsed.delete(file.path)) collapsed.add(file.path)
  const start = rows.fileRow.get(diff.files.indexOf(file))! * H
  glide(() => {
    rebuild()
    if (scroll.scrollTop > start) scroll.scrollTop = start
    draw()
  })
}

async function expand(file: DiffFile, gap: number): Promise<void> {
  const range = gapRange(file, gap)
  if (!range || !served) return
  const id = served.id
  const want = (file.expanded.get(gap)?.count ?? 0) + EXPAND
  const from = gap === 0 ? Math.max(range.from, range.to - want + 1) : range.from
  const to = gap === 0 ? range.to : Math.min(range.to, range.from + want - 1)
  const answer = await orca.plugin.request('diff.lines', { id, path: file.path, from, to }).catch(failure)
  if (served?.id !== id) return
  if (!answer.ok) return status(said(answer), true)
  // Upwards, the whole range is needed for the numbers to be right.
  if (gap === 0 && answer.lines.length < to - from + 1) return status(t('The file changed, or the excerpt is too long.'), true)
  file.total = answer.total
  const start = diff.lines.length
  for (const line of answer.lines) diff.lines.push(` ${line}`)
  if (answer.lines.length) file.expanded.set(gap, { start, count: answer.lines.length })
  const top = scroll.scrollTop
  glide(() => {
    rebuild()
    scroll.scrollTop = top
  })
}

// ---------------------------------------------------------------- navigation

let jump = { row: -1, top: -1 }
function goTo(row: number, third = true): void {
  scroll.scrollTop = Math.max(0, row * H - (third ? scroll.clientHeight / 3 : 0))
  jump = { row, top: scroll.scrollTop }
  draw()
}
const isChange = (row: number) =>
  (at(row, 0) === LINE && !(at(row, 4) && at(row, 5))) || (at(row, 0) === PAIR && at(row, 2) !== at(row, 3))

function nextChange(step: 1 | -1): void {
  // Scrolling is capped at the bottom of the page: start from the last jump, not from the position.
  let row = jump.top === scroll.scrollTop && jump.row >= 0 ? jump.row : topRow() + (step > 0 ? -1 : 0)
  for (row += step; row >= 0 && row < rows.count; row += step) {
    if (isChange(row) && (row === 0 || !isChange(row - 1))) return goTo(row)
  }
}
function nextFile(step: 1 | -1): void {
  const starts = [...rows.fileRow.values()]
  const here = jump.top === scroll.scrollTop && jump.row >= 0 ? jump.row : scroll.scrollTop / H
  const row = step > 0 ? starts.find((start) => start > here) : starts.findLast((start) => start < here)
  if (row !== undefined) goTo(row, false)
}

function runSearch(): void {
  hits = search(diff, queryInput.value, shown)
  hit = -1
  $('hits').textContent = queryInput.value ? (hits.length ? `${hits.length}` : t('None')) : ''
  repaint()
}
function goToHit(step: 1 | -1): void {
  if (!hits.length) return
  hit = hit < 0 ? (step > 0 ? 0 : hits.length - 1) : (hit + step + hits.length) % hits.length
  const { file, line } = hits[hit]!
  $('hits').textContent = `${hit + 1}/${hits.length}`
  if (collapsed.delete(diff.files[file]!.path)) rebuild()
  for (let row = rows.fileRow.get(file)!; row < rows.count && at(row, 1) === file; row++) {
    const kind = at(row, 0)
    if ((kind === LINE && at(row, 2) === line) || (kind === PAIR && (at(row, 2) === line || at(row, 3) === line))) {
      const text = content(line, diff.files[file]!.hunks[0]?.columns ?? 1).toLowerCase()
      const x = text.indexOf(queryInput.value.toLowerCase()) * charWidth
      const width = hbar.clientWidth / (split ? 2 : 1) - 160
      if (x < hbar.scrollLeft || x > hbar.scrollLeft + width) hbar.scrollLeft = Math.max(0, x - width / 2)
      goTo(row)
      return repaint()
    }
  }
}

// ---------------------------------------------------------------- file tree

type Folder = { folders: Map<string, Folder>; files: number[] }
let treeButtons = new Map<number, HTMLElement>()
let treeCurrent: HTMLElement | undefined
const markerY = spring(0, (y) => { $('marker').style.transform = `translateY(${y}px)` }, 0.26)
/** The marker of the current file glides from one file to the next. */
function placeMarker(moving: boolean): void {
  const target = treeCurrent?.offsetParent ? treeCurrent : null
  const wasHidden = $('marker').hidden
  $('marker').hidden = !target
  if (!target) return
  const y = target.getBoundingClientRect().top - $('tree').getBoundingClientRect().top + $('tree').scrollTop
  if (moving && !wasHidden) markerY.to(y)
  else markerY.jump(y)
}

function drawTree(): void {
  const root: Folder = { folders: new Map(), files: [] }
  diff.files.forEach((file, f) => {
    if (!shown(file)) return
    let folder = root
    for (const part of file.path.split('/').slice(0, -1)) {
      let next = folder.folders.get(part)
      if (!next) folder.folders.set(part, (next = { folders: new Map(), files: [] }))
      folder = next
    }
    folder.files.push(f)
  })
  treeButtons = new Map()
  treeCurrent = undefined
  const fill = (parent: HTMLElement, folder: Folder) => {
    for (let [name, child] of folder.folders) {
      while (child.files.length === 0 && child.folders.size === 1) {
        const [[next, only]] = [...child.folders] as [[string, Folder]]
        name += `/${next}`
        child = only
      }
      const details = el('details') as HTMLDetailsElement
      details.open = true
      details.ontoggle = () => placeMarker(false)
      details.append(el('summary', '', name))
      fill(details, child)
      parent.append(details)
    }
    for (const f of folder.files) {
      const file = diff.files[f]!
      const item = button('', '', () => {
        goTo(rows.fileRow.get(f)!, false)
        if (narrow.matches) setSide(false)
      })
      item.append(el('span', `badge ${file.status}`, file.status), el('span', '', file.path.slice(file.path.lastIndexOf('/') + 1)), el('span', 'add', file.added ? `+${file.added}` : ''), el('span', 'del', file.removed ? `−${file.removed}` : ''))
      item.title = file.path
      treeButtons.set(f, item)
      parent.append(item)
    }
  }
  const box = el('div')
  fill(box, root)
  $('files').replaceChildren(...box.childNodes)

  const visible = diff.files.filter(shown)
  const sum = (key: 'added' | 'removed') => visible.reduce((total, file) => total + file[key], 0)
  const count = visible.length === diff.files.length ? `${visible.length}` : `${visible.length}/${diff.files.length}`
  $('stats').hidden = !diff.files.length
  $('stats').replaceChildren(el('span', '', t(diff.files.length === 1 ? '{0} file' : '{0} files', count)), el('span', 'add', `+${sum('added')}`), el('span', 'del', `−${sum('removed')}`))
  $('statuses').replaceChildren(
    ...(Object.keys(STATUS) as Status[]).flatMap((status) => {
      const total = diff.files.filter((file) => file.status === status).length
      if (!total && !statuses.has(status)) return []
      const chip = button(status, `${status} ${total}`, () => {
        if (!statuses.delete(status)) statuses.add(status)
        applyFilter()
      })
      chip.title = STATUS[status]
      chip.setAttribute('aria-label', `${STATUS[status]} : ${total}`)
      chip.setAttribute('aria-pressed', String(statuses.has(status)))
      return [chip]
    })
  )
}

function applyFilter(): void {
  rebuildInPlace(drawTree)
  if (queryInput.value) runSearch()
  if (diff.files.length) applyFilterNotice()
}

// ---------------------------------------------------------------- loading

const failure = (error: unknown) => ({ ok: false as const, error: (error as Error)?.message || t('The worker is not responding.') })
const said = (failed: Failure) => t(failed.error, ...(failed.values ?? []))
function status(text: string, bad = false): void {
  $('status').textContent = text
  $('status').title = text
  $('status').classList.toggle('bad', bad)
}
function notice(text: string | null, ...actions: HTMLElement[]): void {
  message.hidden = text === null
  for (const action of actions) action.className = 'pill'
  message.replaceChildren(...(text === null ? [] : [el('div', '', text), ...actions]))
}

function show(text: string, inPlace: boolean): void {
  const change = () => {
    diff = parseDiff(text)
    tokens = new Map()
    widest = 0
    const last = diff.files.reduce((max, file) => file.hunks.reduce((m, hunk) => Math.max(m, hunk.oldStart + hunk.oldCount, hunk.newStart + hunk.newCount), max), 0)
    rowsBox.style.setProperty('--digits', String(Math.max(3, String(last).length)))
    hits = []
    hit = -1
    drawTree()
  }
  if (inPlace) rebuildInPlace(change)
  else {
    collapsed.clear()
    change()
    scroll.scrollTop = 0
    rebuild()
  }
  jump = { row: -1, top: -1 }
  if (queryInput.value) runSearch()
  if (diff.files.length) applyFilterNotice()
  else notice(workspaceId ? t('No changes.') : t('This file contains no diff.'), ...(workspaceId ? [button('', t('Compare something else'), () => void openPicker())] : []))
}
const applyFilterNotice = () => notice(rows.count ? null : t('No file matches the filter.'))

async function load(next: Source, quiet = false): Promise<void> {
  if (!workspaceId) return
  const run = ++generation
  const stale = () => run !== generation
  if (!quiet) {
    status(t('Reading the diff…'))
    source = next
    // Switching tabs unloads the page: Orca keeps the source and the position.
    orca.document!.setViewState({ top: 0, source })
  }
  const fail = (error: string) => {
    if (stale()) return
    if (quiet) return status(error, true)
    status('')
    served = null
    show('', false)
    $('label').textContent = describe(next)
    notice(error, button('', t('Try again'), () => void load(next)), button('', t('Compare something else'), () => void openPicker()))
  }
  // Orca refuses an `undefined` value: the key must be absent.
  const known = quiet && served ? { known: served.id } : {}
  const opened = await orca.plugin.request('diff.open', { workspaceId, source: next, ...known }, { timeoutMs: 120_000 }).catch(failure)
  if (stale()) return
  if (!opened.ok) return fail(said(opened))
  if (opened.unchanged) return status('')
  const parts: string[] = []
  for (let offset = 0; offset < opened.size; ) {
    const chunk = await orca.plugin.request('diff.chunk', { id: opened.id, offset }).catch(failure)
    if (stale()) return
    if (!chunk.ok) return fail(said(chunk))
    parts.push(chunk.text)
    offset = chunk.next
    if (offset < opened.size) status(t('Loading {0}%', Math.round((offset / opened.size) * 100)))
  }
  served = { id: opened.id, root: opened.root, expandable: opened.expandable }
  $('label').textContent = opened.label ?? describe(next)
  status('')
  show(parts.join(''), quiet)
  if (!quiet) void remember(next)
}

const refresh = () => void load(source, served !== null)

// ---------------------------------------------------------------- choosing the source

function describe(value: Source): string {
  switch (value.kind) {
    case 'worktree': return t('All changes')
    case 'unstaged': return t('Unstaged changes')
    case 'staged': return t('Staged changes')
    case 'commit': return `Commit ${value.ref.slice(0, 40)}`
    case 'range': return `${value.base}${value.mergeBase ? '…' : '..'}${value.head || t('working tree')}`
    case 'files': return `${value.left} → ${value.right}`
    case 'github': return value.url.replace('https://github.com/', '')
  }
}

const recentKey = () => `recent:${workspaceId}`
const recents = async () => ((await orca.storage.get(recentKey()).catch(() => null)) as Source[] | null) ?? []
async function remember(value: Source): Promise<void> {
  const same = JSON.stringify(value)
  const list = [value, ...(await recents()).filter((other) => JSON.stringify(other) !== same)].slice(0, 10)
  await orca.storage.set(recentKey(), list).catch(() => {})
}

/** The source button unfolds into a panel, which folds back into it. Interruptible at any time. */
let pickerFrom = { left: 0, top: 0, width: 0, height: 0 }
let pickerTo = { left: 0, width: 0, height: 0 }
const morph = spring(0, (p) => {
  const mix = (a: number, b: number) => `${a + (b - a) * p}px`
  const style = picker.style
  style.left = mix(pickerFrom.left, pickerTo.left)
  style.top = `${pickerFrom.top}px`
  style.width = mix(pickerFrom.width, pickerTo.width)
  style.height = mix(pickerFrom.height, pickerTo.height)
  style.borderRadius = mix(17, 22)
  // The content only appears once the panel is large enough for it.
  style.setProperty('--open', String(Math.max(0, p * 2 - 1)))
  $('source').style.setProperty('--open', String(Math.min(1, p * 2)))
  if (p === 0 && picker.open) picker.close()
}, 0.34)
const closePicker = () => morph.to(0)
picker.oncancel = (event) => {
  event.preventDefault()
  closePicker()
}
picker.onclose = () => { if (morph.target) morph.jump(0) }

async function openPicker(): Promise<void> {
  if (picker.open) return morph.to(1)
  if (!workspaceId) return
  const [info, recent] = await Promise.all([
    orca.plugin.request('repo.info', { workspaceId }).catch(failure),
    recents()
  ])
  const repo: RepoInfo = info.ok ? info : { ok: true, git: false, branch: '', defaultBase: '', refs: [], commits: [] }
  const choose = (value: Source) => {
    closePicker()
    void load(value)
  }
  const field = (label: string, value = '', list = '') => {
    const input = el('input') as HTMLInputElement
    input.value = value
    input.placeholder = label
    input.setAttribute('aria-label', label)
    input.spellcheck = false
    if (list) input.setAttribute('list', list)
    return input
  }
  const line = (inputs: HTMLInputElement[], build: () => Source) => {
    const box = el('div', 'line')
    const go = () => {
      const empty = inputs.find((input) => !input.value.trim() && !input.dataset.optional)
      if (empty) empty.focus()
      else choose(build())
    }
    for (const input of inputs) input.onkeydown = (event) => { if (event.key === 'Enter') go() }
    box.append(...inputs, button('pill', t('Show'), go))
    return box
  }
  const options = (id: string, values: { value: string; label: string }[]) => {
    const list = el('datalist')
    list.id = id
    list.append(...values.map(({ value, label }) => {
      const option = el('option', '', label) as HTMLOptionElement
      option.value = value
      return option
    }))
    return list
  }

  const parts: HTMLElement[] = []
  if (repo.git) {
    const simple = el('div', 'line')
    simple.append(...([['worktree', t('All changes')], ['unstaged', t('Unstaged')], ['staged', t('Staged')]] as const).map(([kind, name]) => button('pill', name, () => choose({ kind }))))
    const base = field(t('Base'), repo.defaultBase, 'refs')
    const head = field(t('Working tree'), '', 'refs')
    head.dataset.optional = '1'
    const ancestor = el('input') as HTMLInputElement
    ancestor.type = 'checkbox'
    ancestor.checked = true
    const label = el('label')
    label.append(ancestor, t('Since the common ancestor, like a pull request'))
    const commit = field(t('SHA, tag or branch'), '', 'commits')
    parts.push(
      el('h2', '', `${t('Working tree')}${repo.branch ? ` (${repo.branch})` : ''}`), simple,
      el('h2', '', t('Compare two refs')),
      line([base, head], () => ({ kind: 'range', base: base.value.trim(), head: head.value.trim(), mergeBase: ancestor.checked })), label,
      el('h2', '', t('Commit')), line([commit], () => ({ kind: 'commit', ref: commit.value.trim() })),
      options('refs', repo.refs.map((ref) => ({ value: ref, label: '' }))),
      options('commits', repo.commits.map(({ sha, subject }) => ({ value: sha, label: subject })))
    )
  }
  const [left, right] = [field(t('Left file')), field(t('Right file'))]
  const url = field('https://github.com/owner/repo/pull/123')
  parts.push(
    el('h2', '', t('Two files')), line([left, right], () => ({ kind: 'files', left: left.value.trim(), right: right.value.trim() })),
    el('h2', '', t('GitHub pull request or commit')), line([url], () => ({ kind: 'github', url: url.value.trim() }))
  )
  if (recent.length) parts.push(el('h2', '', t('Recent')), ...recent.map((value) => button('recent', describe(value), () => choose(value))))
  if (picker.open) return
  const sheet = $('sheet')
  sheet.replaceChildren(...parts)
  const from = $('source').getBoundingClientRect()
  const width = Math.min(520, innerWidth - 24)
  sheet.style.width = `${width}px`
  picker.showModal()
  pickerFrom = { left: from.left, top: from.top, width: from.width, height: from.height }
  pickerTo = { left: Math.min(from.left, innerWidth - width - 12), width, height: Math.min(sheet.offsetHeight, innerHeight - from.top - 12) }
  sheet.style.maxHeight = `${innerHeight - from.top - 12}px`
  morph.jump(0.001)
  morph.to(1)
}

// ---------------------------------------------------------------- commands

function setSplit(value: boolean): void {
  if (split !== value) rebuildInPlace(() => { split = value })
  paintLayout()
  savePrefs()
}
let thumb = { left: 0, width: 0 }
let thumbFrom = thumb
let thumbTo = thumb
const slide = spring(1, (p) => {
  thumb = { left: thumbFrom.left + (thumbTo.left - thumbFrom.left) * p, width: thumbFrom.width + (thumbTo.width - thumbFrom.width) * p }
  $('thumb').style.transform = `translateX(${thumb.left}px)`
  $('thumb').style.width = `${thumb.width}px`
}, 0.3)
/** The active view's thumb slides from one button to the other, from wherever it is. */
function paintLayout(moving = true): void {
  $('unified').setAttribute('aria-pressed', String(!split))
  $('split').setAttribute('aria-pressed', String(split))
  const { offsetLeft: left, offsetWidth: width } = $(split ? 'split' : 'unified')
  if (moving && left === thumbTo.left && width === thumbTo.width) return
  thumbFrom = thumb
  thumbTo = { left, width }
  if (!moving) return slide.jump(1)
  slide.jump(0)
  slide.to(1)
}
new ResizeObserver(() => paintLayout(false)).observe($('layout'))

const [SIDE_MIN, SIDE_MAX] = [180, 520]
const boundSide = (width: number) => Math.min(SIDE_MAX, Math.max(SIDE_MIN, width))
/** `sideWanted`: saved choice; `sideOpen`: current state, always closed at first in a narrow tab. */
let sideWanted = true
let sideOpen = true
let sideWidth = 260
const side = $('side')
const reveal = spring(1, (p) => {
  side.hidden = p === 0
  side.style.transform = p === 1 ? '' : `translateX(${(p - 1) * (sideWidth + 24)}px)`
  document.documentElement.style.setProperty('--side', `${sideWidth}px`)
  document.documentElement.style.setProperty('--inset', `${narrow.matches ? 0 : p * (sideWidth + 10)}px`)
}, 0.34)
function setSide(open: boolean, moving = true): void {
  sideOpen = open
  $('toggle-side').setAttribute('aria-expanded', String(open))
  side.inert = !open
  if (moving) reveal.to(open ? 1 : 0)
  else reveal.jump(open ? 1 : 0)
}
function savePrefs(): void {
  void orca.storage.set('prefs', { split, side: sideWanted, width: boundSide(sideWidth) }).catch(() => {})
}
function toggleSide(): void {
  setSide(!sideOpen)
  if (narrow.matches) return
  sideWanted = sideOpen
  savePrefs()
}
narrow.onchange = () => setSide(!narrow.matches && sideWanted, false)

const grip = $('grip')
/** Past its bounds, the grip resists instead of stopping dead. */
const resizeSide = (width: number, soft: boolean) => {
  const bound = boundSide(width)
  const over = width - bound
  sideWidth = Math.round(soft ? bound + (over * 33) / (60 + 0.55 * Math.abs(over)) : bound)
  reveal.jump(1)
}
grip.onpointerdown = (event) => {
  grip.setPointerCapture(event.pointerId)
  const offset = event.clientX - sideWidth
  grip.onpointermove = (move) => resizeSide(move.clientX - offset, true)
  grip.onlostpointercapture = () => {
    grip.onpointermove = null
    const back = spring(sideWidth, (width) => { sideWidth = width; reveal.jump(1) }, 0.3)
    back.to(boundSide(sideWidth))
    savePrefs()
  }
}
grip.onkeydown = (event) => {
  const by = event.key === 'ArrowLeft' ? -20 : event.key === 'ArrowRight' ? 20 : 0
  if (!by) return
  event.preventDefault()
  resizeSide(sideWidth + by, false)
  savePrefs()
}

const find = $('find')
const unfold = spring(0, (p) => find.style.setProperty('--p', String(p)), 0.3)
/** The magnifier stretches into a search field, and closes when it is empty. */
function openFind(): void {
  find.classList.add('open')
  unfold.to(1)
  queryInput.select()
  queryInput.focus()
}
function closeFind(): void {
  if (queryInput.value) return
  find.classList.remove('open')
  unfold.to(0)
}
find.addEventListener('focusout', (event) => { if (!find.contains(event.relatedTarget as Node | null)) closeFind() })
$('find-open').onclick = openFind

$('unified').onclick = () => setSplit(false)
$('split').onclick = () => setSplit(true)
$('toggle-side').onclick = toggleSide
$('source').onclick = () => void openPicker()
$('refresh').onclick = refresh
$('hit-next').onclick = () => goToHit(1)
$('hit-prev').onclick = () => goToHit(-1)
picker.onclick = (event) => { if (event.target !== picker) return
  const box = picker.getBoundingClientRect()
  if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) closePicker()
}

let searchTimer = 0
queryInput.oninput = () => {
  clearTimeout(searchTimer)
  searchTimer = window.setTimeout(runSearch, 120)
}
queryInput.onkeydown = (event) => {
  if (event.key === 'Enter') {
    if (searchTimer) { clearTimeout(searchTimer); searchTimer = 0; if (hit < 0) runSearch() }
    goToHit(event.shiftKey ? -1 : 1)
  } else if (event.key === 'Escape') {
    queryInput.value = ''
    runSearch()
    closeFind()
    scroll.focus()
  }
}
let filterTimer = 0
filterInput.oninput = () => {
  clearTimeout(filterTimer)
  filterTimer = window.setTimeout(applyFilter, 120)
}

const KEYS: Record<string, () => void> = {
  n: () => nextChange(1), p: () => nextChange(-1), j: () => nextFile(1), k: () => nextFile(-1),
  s: () => setSplit(!split), b: toggleSide, o: () => void openPicker(), r: refresh,
  '/': openFind, f: () => { if (!sideOpen) toggleSide(); filterInput.select() },
  c: () => { const file = diff.files[at(topRow(), 1)]; if (file) toggleFile(file) }
}
document.addEventListener('keydown', (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key === 'f') {
    event.preventDefault()
    return openFind()
  }
  if (event.metaKey || event.ctrlKey || event.altKey || picker.open || event.target instanceof HTMLInputElement) return
  const action = KEYS[event.key]
  if (!action || (event.key === 'c' && !rows.count)) return
  event.preventDefault()
  action()
})

let frame = 0
scroll.addEventListener('scroll', () => {
  frame ||= requestAnimationFrame(() => {
    frame = 0
    draw()
    orca.document!.setViewState({ top: scroll.scrollTop, source })
  })
})
hbar.addEventListener('scroll', () => rowsBox.style.setProperty('--x', `${hbar.scrollLeft / (split ? 2 : 1)}px`))
scroll.addEventListener('wheel', (event) => {
  const dx = event.shiftKey && !event.deltaX ? event.deltaY : event.deltaX
  if (Math.abs(dx) <= Math.abs(event.shiftKey ? 0 : event.deltaY)) return
  event.preventDefault()
  hbar.scrollLeft += dx
}, { passive: false })
new ResizeObserver(() => draw()).observe(scroll)

// ---------------------------------------------------------------- startup

async function applyTypography(): Promise<void> {
  const type = await orca.host.call('editor.readTypography').catch(() => null)
  if (type) {
    H = Math.max(18, Math.round(type.lineHeight || type.fontSize * 1.5))
    const style = document.documentElement.style
    style.setProperty('--h', `${H}px`)
    style.setProperty('--code', `${type.fontSize}px`)
    style.setProperty('--code-font', type.cssFontFamily)
  }
  const context = document.createElement('canvas').getContext('2d')!
  context.font = `${getComputedStyle(rowsBox).fontSize} ${getComputedStyle(rowsBox).fontFamily}`
  charWidth = context.measureText('0'.repeat(100)).width / 100
}

document.documentElement.lang = t('Search') === 'Search' ? 'en' : 'fr'
for (const name of ['title', 'aria-label', 'placeholder']) {
  for (const node of document.querySelectorAll(`[${name}]`)) node.setAttribute(name, t(node.getAttribute(name)!))
}
$('label').textContent = t('Loading…')
$('unified').querySelector('span')!.textContent = t('Unified')
$('split').querySelector('span')!.textContent = t('Side by side')

const prefs = (await orca.storage.get('prefs').catch(() => null)) as { split?: boolean; side?: boolean; width?: number } | null
split = prefs?.split ?? false
sideWidth = boundSide(prefs?.width ?? 260)
sideWanted = prefs?.side !== false
setSide(sideWanted && !narrow.matches, false)
paintLayout(false)
for (const node of document.querySelectorAll<HTMLElement>('.glass:not(#side)')) lens(node, node === picker ? 60 : 30, node === picker ? 22 : 13)
await applyTypography()
orca.on('editor.typography.changed', () => void applyTypography().then(rebuild))
orca.plugin.on('repo.changed', ({ root }) => { if (served?.root === root) refresh() })

/** A `.diffview` names a workspace; any other text is the diff itself. */
function workspaceOf(text: string): string | null {
  if (!text.trimStart().startsWith('{')) return null
  try {
    const stub = JSON.parse(text)
    return stub.diffViewer === 1 && typeof stub.workspaceId === 'string' ? stub.workspaceId : null
  } catch {
    return null
  }
}

let first = true
orca.document!.onDidChange(async ({ content: document }) => {
  if (document.kind !== 'text') return
  const view = first ? (orca.document!.getViewState() as { top?: number; source?: Source } | null) : null
  workspaceId = workspaceOf(document.text)
  $<HTMLButtonElement>('source').disabled = !workspaceId
  $('refresh').hidden = !workspaceId
  if (workspaceId) {
    await load(view?.source ?? source, !first && served !== null)
  } else {
    served = null
    $('label').textContent = t('Diff file')
    show(document.text, !first)
  }
  if (view?.top) scroll.scrollTop = view.top
  if (first) scroll.focus()
  first = false
})
