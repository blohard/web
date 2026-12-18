import assert from 'node:assert/strict'
import test from 'node:test'
import { checkDeployment, checkHost } from './check-deployment.mjs'
const a = `0x${'11'.repeat(20)}`, b = `0x${'22'.repeat(20)}`, c = `0x${'33'.repeat(20)}`
const build = { chains: [8453, 84532], market: a, devFund: b }
const status = () => ({ keyrings: [{ chain: 84532, market: a }], chains: [
  { id: 84532, blocking: { gate: b }, key_gates: { holders: a, holders_blocklist: c } },
] })
test('deployment check rejects mismatched and incompletely verified host setups', () => {
  assert.doesNotThrow(() => checkDeployment(build, status()))
  for (const mutate of [
    s => { s.keyrings[0].market = b }, s => { s.keyrings[0].chain = 8453 }, s => { delete s.keyrings },
    s => { delete s.chains[0].blocking }, s => { delete s.chains[0].key_gates.holders },
    s => { delete s.chains[0].key_gates.holders_blocklist }, s => { s.chains[0].id = 8453 },
    s => { s.chains.push(s.chains[0]) },
  ]) {
    const s = status(); mutate(s)
    assert.throws(() => checkDeployment(build, s))
  }
  assert.throws(() => checkDeployment({ ...build, devFund: null }, status()))
  assert.throws(() => checkDeployment({ ...build, market: 'invalid' }, status()))
  assert.throws(() => checkDeployment({ ...build, chains: [8453] }, status()))
})
test('disabled keys require both build and host to agree', () => {
  const disabled = { chains: [8453, 84532], market: null, devFund: null }
  assert.doesNotThrow(() => checkDeployment(disabled, { chains: [] }))
  assert.throws(() => checkDeployment(disabled, status()))
  assert.throws(() => checkDeployment(build, { chains: [] }))
})

test('both chains verify independently even with the same market address', () => {
  const s = status()
  s.keyrings.push({ chain: 8453, market: a })
  s.chains.push({ ...s.chains[0], id: 8453 })
  assert.doesNotThrow(() => checkDeployment(build, s))
  s.chains[1].key_gates = { holders: a }
  assert.throws(() => checkDeployment(build, s), /verified/)
  s.chains[1].key_gates = s.chains[0].key_gates
  s.keyrings[1].market = b
  assert.throws(() => checkDeployment(build, s), /markets differ/)
})

const origin = 'https://host.example'
const bodies = '/api/bodies'
const names = '/api/names'
const activations = '/api/chains/84532/key-activations'

function mockHost(t, advertised, override = {}) {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url.origin, origin)
    if (url.pathname === '/api/status') return Response.json(advertised)
    assert.equal(init.method, 'POST')
    calls.push([url.pathname, JSON.parse(init.body)])
    if (override[url.pathname]) return override[url.pathname]
    const code = url.pathname === bodies ? 'invalid_body_count' : 'invalid_account_count'
    return Response.json({ code }, { status: 400 })
  })
  return calls
}

test('publication checks body reads and every enabled key market', async t => {
  const s = status()
  s.keyrings.push({ chain: 8453, market: a })
  s.chains.push({ ...s.chains[0], id: 8453 })
  const calls = mockHost(t, { ...s, store: {}, gateway: { names: true } })
  await checkHost(build, origin)
  assert.deepEqual(calls, [
    [names, { accounts: [] }], [bodies, { hashes: [] }], [activations, { accounts: [] }],
    ['/api/chains/8453/key-activations', { accounts: [] }],
  ])
})

test('publication skips only the roles the host does not serve', async t => {
  const s = { ...status(), store: null }
  const calls = mockHost(t, s)
  await checkHost(build, origin)
  assert.deepEqual(calls, [[activations, { accounts: [] }]])
  s.store = {}
  s.keyrings = []
  calls.length = 0
  await checkHost({ ...build, market: null, devFund: null }, origin)
  assert.deepEqual(calls, [[bodies, { hashes: [] }]])
})

for (const path of [bodies, activations, names]) {
  test(`publication requires the batch handler at ${path}`, async t => {
    const override = {}
    mockHost(t, { ...status(), store: {}, gateway: { names: true } }, override)
    for (const response of [
      new Response(null, { status: 404 }),
      new Response('<html>app shell</html>'),
      Response.json({ code: 'bad_request' }, { status: 400 }),
    ]) {
      override[path] = response
      await assert.rejects(checkHost(build, origin), error => error.message.includes(path))
    }
    for (const status of [429, 503]) {
      override[path] = new Response(null, { status })
      await assert.rejects(checkHost(build, origin), /temporarily unavailable/)
    }
  })
}
