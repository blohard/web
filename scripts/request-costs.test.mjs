// Application-reader call budgets, not timing benchmarks. Count every host
// request, including any unexpected per-card state, body or history reads.
import assert from 'node:assert/strict'
import { after, beforeEach, test } from 'node:test'
import { zeroAddress } from 'viem'
import { load, mock, install, teardown, address, feedPost, feedHistory, counted, gateChanged,
  makePost, sign, txHash, posted } from './host-harness.mjs'
const { loadFeed, olderFeed, resumeFeed, peekFeed } = await load('features/streams/feed.ts')
const { readThread, replySlice } = await load('features/streams/replies.ts')
const { gates } = await load('lib/gates.svelte.ts')
const { getMessage } = await load('lib/messages.ts')
const { recoverPost } = await load('features/publishing/recovery.ts')
const { savePending, listPending } = await load('features/publishing/pending.ts')
const { TOMBSTONE } = await load('lib/board.ts')
const { bodyRecord } = await load('features/publishing/posting.ts')
const { loadBody } = await load('lib/content.ts')
const { host } = await load('lib/host.svelte.ts')
const sessions = new Map()
beforeEach(() => { sessions.clear(); install() })
after(teardown)

async function budget(expected, work) {
  mock.calls = []
  const result = await work()
  const counts = {}
  for (const call of mock.calls) counts[call.method] = (counts[call.method] ?? 0) + 1
  assert.deepEqual(counts, expected)
  return result
}
async function cardReads(posts) {
  await Promise.all(posts.map(async (p) => {
    await getMessage(mock.chain, p.id)
    if (await gates.ensureMessage(mock.chain, p.id) === zeroAddress) await gates.ensureAuthor(mock.chain, p.author)
  }))
}
async function feedCards(pending) {
  const page = await counted(pending)
  await cardReads(page.rows.slice(0, page.limit).map((r) => r.lead))
  assert.equal(page.counts.size, page.rows.slice(0, page.limit).length)
  return page
}

for (const [historySize, retained] of [[100, 20], [2000, 200]]) {
  test(`feed request budget: ${historySize} posts, ${retained} retained rows`, async () => {
    const history = Array.from({ length: historySize }, (_, i) => feedPost(i + 1, 0, address((32 + i % 20).toString(16))))
    feedHistory(history)
    const filter = { kind: 'timeline' }
    let page = await budget({ feed: 1 }, () => feedCards(loadFeed(mock.chain, filter)))
    assert.equal(page.rows.length, 20)
    assert.equal(mock.calls[0].limit, 20)
    if (retained > 20) {
      page = await budget({ feed: 4 }, () => feedCards(olderFeed(mock.chain, filter, retained)))
      assert.deepEqual(mock.calls.map((c) => c.limit), [50, 50, 50, 30])
    }
    assert.equal(page.rows.length, retained)
    page = await budget({ changes: 1 }, () => feedCards(loadFeed(mock.chain, filter, { limit: retained })))
    const before = page.rows.map((r) => r.key)
    feedHistory([...history, feedPost(historySize + 1)])
    assert.equal(await budget({ changes: 1 }, () => peekFeed(mock.chain, filter)), 1)
    assert.deepEqual(page.rows.map((r) => r.key), before, 'poll only cues')
    page = await budget({ changes: 1 }, () => feedCards(loadFeed(mock.chain, filter, { limit: retained })))
    assert.equal(page.rows.length, retained + 1)
    assert.equal(page.rows[0].lead.id, BigInt(historySize + 1))
    gateChanged(BigInt(historySize), TOMBSTONE, BigInt(historySize + 2))
    page = await budget({ changes: 1 }, () => feedCards(loadFeed(mock.chain, filter, { limit: retained })))
    assert.ok(!page.rows.some((r) => r.lead.id === BigInt(historySize)))
    const heldRows = page.rows.length, oldLogs = mock.logs
    feedHistory(Array.from({ length: 51 }, (_, i) => feedPost(historySize + 3 + i)))
    mock.logs = [...oldLogs, ...mock.logs]
    page = await budget({ changes: 2 }, () => feedCards(loadFeed(mock.chain, filter, { limit: page.limit })))
    assert.equal(page.rows.length, heldRows + 51, 'a two-page update adds all new rows')
  })
}

for (const depth of [1, 5]) test(`Home batches 20 distinct parents and their counts at depth ${depth}`, async () => {
  const followed = address('66'), other = address('77')
  const posts = Array.from({ length: 20 * (depth + 1) }, (_, i) =>
    feedPost(i + 1, i < 20 ? 0 : i - 19, i < 20 * depth ? other : followed))
  feedHistory(posts)
  const filter = { kind: 'following', authors: [followed], includeRepliesToViewer: false }
  const page = await budget({ feed: 1, state: 1 }, () => counted(loadFeed(mock.chain, filter)))
  const parents = posts.slice(-40, -20).reverse()
  assert.deepEqual(page.rows.map(row => row.root.id), parents.map(p => p.id))
  assert.deepEqual(mock.calls[1].ids, parents.map(p => String(p.id)))
  assert.equal(page.counts.size, 40)
  for (const parent of parents) assert.equal(page.counts.get(parent.id), 1)
  await budget({}, () => cardReads(posts.slice(-40)))
  await budget({}, () => counted(resumeFeed(mock.chain, filter)))
})

for (const children of [100, 2000]) {
  test(`thread request budget: ${children} direct replies`, async () => {
    feedHistory([feedPost(1), feedPost(2, 1), ...Array.from({ length: children }, (_, i) => feedPost(i + 3, 2))])
    const root = await budget({ message: 1 }, () => readThread(sessions, mock.chain, 2n))
    assert.equal(root.parent.id, 1n)
    assert.equal(new URL(mock.calls[0].url, 'https://client.invalid').searchParams.get('ancestors'), '1')
    let slice = await budget({ replies: 1 }, async () => {
      const result = await replySlice(mock.chain, root.replies, 2n, 20)
      await cardReads([root.record, root.parent, ...result.list])
      return result
    })
    assert.equal(slice.total, children)
    assert.equal(slice.list.length, 20)
    const last = BigInt(children + 2)
    slice = await budget({ message: 1 }, () => replySlice(mock.chain, root.replies, 2n, 20, last))
    assert.equal(slice.list.at(-1).id, last)
    assert.equal(slice.list.length, 21, 'reveal does not fill the gap')
    // A refresh answers the root and its parent from the changes it read.
    const refreshed = await budget({ changes: 1 }, () => readThread(sessions, mock.chain, 2n))
    await budget({}, async () => {
      const same = await replySlice(mock.chain, refreshed.replies, 2n, 20)
      assert.deepEqual(same.list.map((r) => r.id), slice.list.map((r) => r.id))
      await cardReads([refreshed.record, refreshed.parent, ...same.list])
    })
    const more = await budget({ replies: 1 }, () => replySlice(mock.chain, refreshed.replies, 2n, 40))
    assert.equal(mock.calls[0].cursor.after, '22')
    assert.equal(more.loaded, 40)
    assert.equal(more.list.at(-1).id, last)
  })
}

test('one known pending hash costs one receipt read and one journal lookup, regardless of chain age', async () => {
  const post = makePost(true); sign(post); post.txHash = txHash
  await savePending(post)
  mock.receiptMissing = true; mock.relayStatus = 200
  for (const head of [100n, 20_000_000n]) {
    mock.head = head
    await budget({ transaction: 1, relay: 1, upload: 2 }, () => recoverPost(mock.chain, post))
    assert.equal((await listPending())[0].records.length, 2, 'held bytes remain retryable')
  }
  mock.receiptMissing = false
  mock.logs = [posted(post)]
  // Simulate promotion while waiting for the receipt. Both verified content
  // probes succeed, so the confirmed pass must not upload either record again.
  for (const record of post.records) mock.bodies.set(record.hash, record.bytes)
  // Receipt identity is checked against the accepted index: one checkpoint
  // snapshot and one pinned record read are required even on the fast path.
  const result = await budget({ transaction: 1, state: 1, message: 1, content: 2 }, () => recoverPost(mock.chain, post))
  assert.equal(result.done, true)
  assert.deepEqual(await listPending(), [])
})

test('a hundred cards sharing one body make one download; a miss retries once and a verified body stays cached', async () => {
  const body = bodyRecord(`request-cost fixture ${mock.chain.id}`)
  const cards = () => Promise.all(Array.from({ length: 100 }, (_, i) =>
    loadBody(body.hash, { chainId: mock.chain.id, messageId: BigInt(i + 1) })))
  const missing = await budget({ content: 1 }, cards)
  assert.ok(missing.every((b) => b.kind === 'missing'))
  mock.bodies.set(body.hash, body.bytes)
  const loaded = await budget({ content: 1 }, cards)
  assert.ok(loaded.every((b) => b.kind === 'text' && b === loaded[0]))
  const refreshed = await budget({}, cards)
  assert.ok(refreshed.every((b) => b === loaded[0]))
})

test('a body batch checks each hash and cap, keeps good siblings and only refetches explicit peer misses', async () => {
  host.status = { store: { max_content_size: 128 } }
  const records = Array.from({ length: 7 }, (_, i) => bodyRecord(`mixed batch ${i}`))
  const encoded = i => ({ data: Buffer.from(records[i].bytes).toString('base64') })
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push(url)
    if (url !== '/api/bodies') return new Response(records[6].bytes)
    const { hashes } = JSON.parse(init.body)
    if (calls.length > 1) return Response.json(hashes.map(hash => encoded(records.findIndex(r => r.hash === hash))))
    assert.deepEqual(hashes, records.map(r => r.hash))
    return Response.json([encoded(0), encoded(0), { code: 'taken_down' }, { code: 'content_not_found' },
      { data: Buffer.alloc(129).toString('base64') }, { data: '!!!' }, { code: 'fetch_single' }])
  }
  const read = () => Promise.all(records.map((r, i) => loadBody(r.hash, { chainId: mock.chain.id, messageId: BigInt(i + 1) })))
  const first = await read()
  assert.deepEqual(first.map(b => b.kind), ['text', 'mismatch', 'taken-down', 'missing', 'error', 'error', 'text'])
  assert.deepEqual(calls, ['/api/bodies', `/api/content/${records[6].hash}?chain_id=${mock.chain.id}&message_id=7`])
  const next = await read()
  assert.ok(next.every((b, i) => b.text === `mixed batch ${i}`))
  assert.equal(first[0], next[0])
  assert.equal(first[6], next[6])
  assert.equal(calls.length, 3)
})

test('large stores return small bodies together and overflow continues as one smaller batch', async () => {
  host.status = { store: { max_content_size: 1 << 20 } }
  const records = Array.from({ length: 4 }, (_, i) => bodyRecord(`overflow batch ${i}`))
  const sizes = []
  globalThis.fetch = async (url, init) => {
    const { hashes } = JSON.parse(init.body)
    sizes.push(hashes.length)
    return Response.json(hashes.map((hash, i) => sizes.length === 1 && i > 0
      ? { code: 'deferred' } : { data: Buffer.from(records.find(r => r.hash === hash).bytes).toString('base64') }))
  }
  const results = await Promise.all(records.map((r, i) => loadBody(r.hash, { chainId: mock.chain.id, messageId: BigInt(i + 1) })))
  assert.deepEqual(sizes, [4, 3])
  assert.deepEqual(results.map(b => b.text), records.map((_, i) => `overflow batch ${i}`))
})

test('a failed or truncated batch and a host making no progress never fan out into single reads', async () => {
  const records = Array.from({ length: 20 }, (_, i) => bodyRecord(`failed batch ${i}`))
  for (const response of [null, [{ code: 'content_not_found' }], Array(20).fill({ code: 'deferred' })]) {
    const calls = []
    globalThis.fetch = async url => {
      calls.push(url)
      return response ? Response.json(response) : new Response(null, { status: 503 })
    }
    const results = await Promise.all(records.map((r, i) => loadBody(r.hash, { chainId: mock.chain.id, messageId: BigInt(i + 1) })))
    assert.deepEqual(calls, ['/api/bodies'])
    assert.ok(results.every(b => b.kind === 'error'))
  }
})

test('slow anchored downloads share the single-read limit and leave body batches free', async () => {
  const records = Array.from({ length: 5 }, (_, i) => bodyRecord(`waiting for a peer ${i}`))
  const read = i => loadBody(records[i].hash, { chainId: mock.chain.id, messageId: BigInt(i + 1) })
  const release = Promise.withResolvers(), calls = [], pending = []
  globalThis.fetch = async (url, init) => {
    if (url === '/api/bodies') {
      const { hashes } = JSON.parse(init.body)
      calls.push(hashes.length)
      return Response.json(hashes.map(() => ({ code: 'content_not_found' })))
    }
    calls.push('single')
    await release.promise
    return new Response(null, { status: 404 })
  }
  try {
    for (const i of [0, 1, 2]) {
      pending.push(read(i))
      await new Promise(resolve => setImmediate(resolve))
    }
    pending.push(read(3), read(4))
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(calls, ['single', 'single', 2])
  } finally {
    release.resolve()
    await Promise.all(pending)
  }
  assert.deepEqual(calls, ['single', 'single', 2, 'single'])
})

test('a gateway without a store reports missing bodies without fetching each post', async t => {
  const previous = host.status
  t.after(() => { host.status = previous })
  host.status = { store: null }
  const records = Array.from({ length: 3 }, (_, i) => bodyRecord(`no store ${i}`))
  const read = i => loadBody(records[i].hash, { chainId: mock.chain.id, messageId: BigInt(i + 1) })
  const calls = []
  globalThis.fetch = async url => {
    calls.push(url)
    return Response.json({ code: 'no_store', error: 'this host stores no content' }, { status: 404 })
  }
  const single = await read(0)
  const group = await Promise.all([read(1), read(2)])
  assert.deepEqual([single, ...group].map(b => b.kind), ['missing', 'missing', 'missing'])
  assert.deepEqual(calls, [])
})
