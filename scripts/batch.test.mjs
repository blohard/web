import assert from 'node:assert/strict'
import { test } from 'node:test'
import { batch, sharedTimer } from '../src/shared/batch.ts'

test('weighted batches keep each snapshot together and bound concurrency across groups', async () => {
  const seen = [], release = Promise.withResolvers()
  let active = 0
  const read = batch(async asks => {
    seen.push(asks.map(a => a.input))
    assert.ok(++active <= 2)
    await release.promise
    active--
    for (const a of asks) a.resolve(a.input)
  }, { weight: size => size })
  const pending = Promise.all([read(30), read(20), read(1), read(3, 'other')])
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(seen, [[30, 20], [1]])
  release.resolve()
  assert.deepEqual(await pending, [30, 20, 1, 3])
  assert.deepEqual(seen[2], [3])
})

test('retry timers wake a group together and skip unmounted cards', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 25 })
  const later = sharedTimer(), calls = []
  later(() => calls.push(1), 4000)
  t.mock.timers.tick(90)
  const cancel = later(() => calls.push(2), 4000)
  later(() => calls.push(3), 4000)
  cancel()
  t.mock.timers.tick(4009)
  assert.deepEqual(calls, [])
  t.mock.timers.tick(1)
  assert.deepEqual(calls, [1, 3])
})

test('requests arriving while all slots are busy fill the waiting batch across turns', async () => {
  const seen = [], release = Promise.withResolvers()
  const read = batch(async asks => {
    seen.push(asks.map(a => a.input))
    await release.promise
    for (const a of asks) a.resolve(a.input)
  }, { concurrency: 1, weight: value => value })
  const pending = []
  for (const value of [1, 28, 22, 30, 20]) {
    pending.push(read(value))
    await new Promise(resolve => setImmediate(resolve))
  }
  assert.deepEqual(seen, [[1]])
  release.resolve()
  assert.deepEqual(await Promise.all(pending), [1, 28, 22, 30, 20])
  assert.deepEqual(seen, [[1], [28, 22], [30, 20]])
})

test('a slower retry interleaved with short polls does not split the next batch', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const later = sharedTimer(), calls = []
  later(() => calls.push(1), 75)
  later(() => calls.push(2), 2000)
  t.mock.timers.tick(20)
  later(() => calls.push(3), 75)
  t.mock.timers.tick(155)
  assert.deepEqual(calls, [1, 3])
  t.mock.timers.tick(2000)
  assert.deepEqual(calls, [1, 3, 2])
})
