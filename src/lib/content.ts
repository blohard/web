// Bodies, reused for up to five minutes while retained. A record's bytes never
// change, but the host may take them down: a body that arrived and verified is
// kept as interpreted for as long as the host lets caches keep it. A miss, a
// takedown or a failure is not kept, so the next ask, on a refresh, tries the
// host again. Nothing already shown changes by itself.
import type { Hex } from 'viem'
import { ReadCache } from '../shared/read-cache'
import { interpret, type Body } from './body'
import { fetchContent, verifiedContent, type Anchor, type Content } from './store'
import { Slots } from '../shared/slots'
import { batch } from '../shared/batch'
import { requestPath } from './api'
import { host } from './host.svelte'

/** How long the host lets caches keep content before asking again. */
const FRESH_MS = 5 * 60_000

// Verified bytes remain cacheable even when their envelope or media type is unknown.
const bodies = new ReadCache<string, Body>(FRESH_MS, 512,
  body => body.kind === 'text' || body.kind === 'no-envelope' || body.kind === 'unknown-type')

const singles = new Slots(2)

type BodyRead = { hash: Hex; anchor: Anchor; cap: number }

async function unpack({ hash, anchor, cap }: BodyRead, item: { data?: unknown; code?: unknown }): Promise<Content> {
  if (item?.code === 'taken_down') return { ok: false, reason: 'taken_down', detail: 'removed by this host' }
  if (item?.code === 'content_not_found') return { ok: false, reason: 'missing', detail: 'this host does not have the bytes' }
  // Only a peer pull, attachment or old oversized record needs the anchored route.
  if (item?.code === 'fetch_single') return singles.run(() => fetchContent(hash, anchor))
  if (item?.code !== undefined || typeof item?.data !== 'string' || item.data.length > Math.ceil(cap / 3) * 4) {
    throw new Error('invalid message body')
  }
  const raw = atob(item.data)
  if (raw.length > cap) throw new Error('oversized message body')
  return verifiedContent(hash, Uint8Array.from(raw, c => c.charCodeAt(0)))
}

const grouped = batch<BodyRead, Content>(async asks => {
  if (asks.length === 1) {
    const { hash, anchor } = asks[0].input
    asks[0].resolve(await fetchContent(hash, anchor))
    return
  }
  // Only oversized pages need a second request. Always require forward progress.
  while (asks.length) {
    const results = await requestPath<unknown>('/api/bodies', { hashes: asks.map(ask => ask.input.hash) })
    if (!Array.isArray(results) || results.length !== asks.length) throw new Error('incomplete message bodies')
    const deferred = []
    for (const [i, ask] of asks.entries()) {
      if (results[i]?.code === 'deferred') deferred.push(ask)
      else ask.resolve(unpack(ask.input, results[i]))
    }
    if (deferred.length === asks.length) throw new Error('empty body batch')
    asks = deferred
  }
})

async function readBody(hash: Hex, anchor: Anchor): Promise<Content> {
  const cap = host.status?.store?.max_content_size ?? (1 << 20)
  return grouped({ hash, anchor, cap })
    .catch(() => ({ ok: false, reason: 'error', detail: 'could not download the content from the host' }))
}

/** Share outstanding reads; reuse a completed body while it is fresh and retained. */
export function loadBody(hash: Hex, anchor: Anchor): Promise<Body> {
  return bodies.read(hash.toLowerCase(), async () => interpret(await readBody(hash, anchor)))
}
