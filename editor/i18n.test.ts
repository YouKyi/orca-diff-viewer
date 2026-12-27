import { readFileSync } from 'node:fs'
import { assert, test } from 'orca/testing'
import { FR, translator } from './i18n'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')

test('every text of the page and the worker has a French translation', () => {
  const code = ['./main.ts', '../worker/git.ts', '../worker/main.ts'].map(read).join('\n')
  const texts = [
    ...[...code.matchAll(/\b(?:t|UserError)\(\s*'((?:[^'\\]|\\.)*)'/g)].map((match) => match[1]!.replaceAll('\\n', '\n')),
    ...[...read('./index.html').matchAll(/(?:title|aria-label|placeholder)="([^"]+)"/g)].map((match) => match[1]!)
  ]
  assert.ok(texts.length > 60)
  assert.deepEqual(texts.filter((text) => !FR[text]), [])
  const holes = (text: string) => (text.match(/\{\d\}/g) ?? []).sort().join()
  for (const [english, french] of Object.entries(FR)) assert.equal(holes(english), holes(french), english)
})

test('language, values and unknown texts', () => {
  assert.equal(translator('fr-FR')('{0} hidden lines', 3), '3 lignes masquées')
  assert.equal(translator('en')('{0} hidden lines', 3), '3 hidden lines')
  assert.equal(translator('fr')('fatal: {0} HEAD@{1}'), 'fatal: {0} HEAD@{1}')
})
