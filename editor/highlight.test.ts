import { assert, test } from 'orca/testing'
import { languageOf, tokenize } from './highlight'

test('language from the path', () => {
  assert.deepEqual(
    ['a/main.yml', 'x.yml.j2', 'Dockerfile', 'src/a.tsx', 'LICENSE', 'a.unknown'].map(languageOf),
    ['yml', 'yml', 'dockerfile', 'tsx', null, null]
  )
})

test('a two-line comment keeps its class, lengths follow the text', () => {
  const lines = ['/* <a> &', "'fin' */ const x = 1", '']
  const tokens = tokenize(lines, 'typescript')
  assert.deepEqual(tokens.map((line) => line.reduce((sum, [length]) => sum + length, 0)), lines.map((line) => line.length))
  assert.deepEqual([tokens[0]![0]![1], tokens[1]![0]![1]], ['hljs-comment', 'hljs-comment'])
})
