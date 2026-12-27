import { assert, test } from 'orca/testing'
import { lensMap, step } from './glass'

test('the spring arrives without overshooting, however time is sliced', () => {
  let [x, v] = [0, 0]
  for (let i = 0; i < 120; i++) {
    ;[x, v] = step(x, v, 100, 1 / 120, 0.32)
    assert.ok(x <= 100)
  }
  assert.ok(Math.abs(x - 100) < 0.01)
  const once = step(0, 50, 100, 0.1, 0.32)
  const twice = step(...step(0, 50, 100, 0.05, 0.32), 100, 0.05, 0.32)
  assert.ok(Math.abs(once[0] - twice[0]) < 1e-9 && Math.abs(once[1] - twice[1]) < 1e-9)
})

test('the lens is neutral at the center and pulls inwards at the edges', () => {
  const [w, h] = [60, 40]
  const map = lensMap(w, h, 12, 10)
  const at = (x: number, y: number) => [...map.slice((y * w + x) * 4, (y * w + x) * 4 + 2)]
  assert.deepEqual(at(30, 20), [128, 128])
  assert.ok(at(0, 20)[0]! > 220 && at(59, 20)[0]! < 40)
  assert.ok(at(30, 0)[1]! > 220 && at(30, 39)[1]! < 40)
})
