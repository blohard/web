// Avatar images are shared across rows and cached in IndexedDB for seven days,
// after which they are dropped: the cache holds a week of reading, not every
// author ever seen.
// Fetching an image reveals the visit to its host; caching reduces those requests.
// A name owner controls what the avatar URL returns, so the download is bounded
// while it streams, and downloaded SVG is refused: as an image its scripts are inert, but
// a blob URL of ours opened as a document would run them as this origin.
import { sha256, stringToBytes } from 'viem'
import { sharedRead } from '../shared/shared-read'
import { responseBytes, ResponseTooLarge } from '../shared/response-bytes.ts'
import { STORES, across, tx } from './db'

type Cached = { address: string; url: string; fetchedAt: number } & ({ blob: Blob } | { inline: string })
const MAX_INLINE = 8 << 10

/** Only these complete data URLs may reach an image element. Check disk hits too. */
export function isInlineAvatar(data: string): boolean {
  if (data.length > MAX_INLINE || !/^data:image\/(?:png|jpeg|webp|svg\+xml);base64,/.test(data)) return false
  const encoded = data.slice(data.indexOf(',') + 1)
  // atob alone accepts missing padding and whitespace.
  try { return !!encoded && btoa(atob(encoded)) === encoded } catch { return false }
}

export const isInlineKey = (key: string) => /^inline:0x[0-9a-f]{64}$/.test(key)
const inlineKey = (data: string) => 'inline:' + sha256(stringToBytes(data))
const cacheKey = (address: string, url: string) => JSON.stringify([address.toLowerCase(), url])

const TTL = 7 * 24 * 60 * 60_000
const MAX_BYTES = 1 << 20
const TIMEOUT_MS = 15_000
const PRUNE_BATCH = 64
const MAX_ENTRIES = 256
const MAX_CACHED_BYTES = 32 << 20
/** A failure or refusal is asked about again after an hour; only a picture is kept longer. */
const NEGATIVE_TTL = 60 * 60_000

/** Refused: not a picture this client shows, or too large. */
const REFUSED = false

/** A picture type this client shows. The parameters a type may carry (a charset) are not part of the answer. */
const showable = (type: string) => {
  const bare = type.split(';')[0].trim().toLowerCase()
  return bare.startsWith('image/') && bare !== 'image/svg+xml'
}

/** Strings are checked inline images. Only a failed HTTPS request permits URL fallback (null). */
type Picture = Blob | string | null | false
type Entry = { picture: Picture; at: number }
const fresh = (entry: Entry) => Date.now() - entry.at < (entry.picture ? TTL : NEGATIVE_TTL)
const size = (p: Picture) => typeof p === 'string' ? p.length : p ? p.size : 0

export class Avatars {
  // Least recently read first. Mounted components retain their own picture;
  // evicting here must not invalidate them or start new requests from them.
  private ready = new Map<string, Entry>()
  private inflight = new Map<string, Promise<Picture>>()
  private pruning: Promise<void> | undefined

  /** Short transactions let new picture reads through during a large sweep. */
  private async prune() {
    const cutoff = Date.now() - TTL
    let after: IDBValidKey | undefined
    do {
      const range = after === undefined ? undefined : IDBKeyRange.lowerBound(after, true)
      after = undefined
      await across([STORES.avatars], 'readwrite', t => {
        const request = t.objectStore(STORES.avatars).openCursor(range)
        let seen = 0
        request.onsuccess = () => {
          const cursor = request.result
          if (!cursor) return
          if ((cursor.value as Cached).fetchedAt < cutoff) cursor.delete()
          if (++seen === PRUNE_BATCH) after = cursor.key
          else cursor.continue()
        }
      })
    } while (after !== undefined)
  }

  private async save(value: Cached) {
    await tx(STORES.avatars, 'readwrite', s => { s.put(value) }).catch(() => {})
    this.pruning ??= this.prune().catch(() => {})
  }

  /** Seed memory before publishing the name. Only the small key goes into localStorage. */
  storeInline(address: string, data: string): string {
    const url = inlineKey(data), at = Date.now()
    this.remember(cacheKey(address, url), { picture: data, at })
    void this.save({ address: address.toLowerCase(), url, inline: data, fetchedAt: at })
    return url
  }

  /** Each mounted avatar owns its object URL. Inline images never get one. */
  read(address: string, url: string, refill?: () => Promise<void>): Promise<Picture> {
    const k = cacheKey(address, url)
    const known = this.ready.get(k)
    if (known && fresh(known)) {
      this.ready.delete(k)
      this.ready.set(k, known)
      return Promise.resolve(known.picture)
    }
    this.ready.delete(k)
    return sharedRead(this.inflight, k, async () => {
      const who = address.toLowerCase()
      const hit = await tx<Cached | undefined>(STORES.avatars, 'readonly', s => s.get(who)).catch(() => undefined)
      this.pruning ??= this.prune().catch(() => {})
      const cached = hit && hit.url === url && Number.isFinite(hit.fetchedAt) && Date.now() - hit.fetchedAt < TTL

      if (isInlineKey(url)) {
        if (cached && 'inline' in hit && typeof hit.inline === 'string' && isInlineAvatar(hit.inline) && inlineKey(hit.inline) === url) {
          return this.remember(k, { picture: hit.inline, at: hit.fetchedAt })
        }
        // The name survived its picture. One shared name read can restore
        // this key or publish a different one, which the card will follow.
        if (!this.ready.has(k)) await refill?.().catch(() => {})
        return this.ready.get(k)?.picture ?? this.remember(k, { picture: REFUSED, at: Date.now() })
      }

      if (cached && 'blob' in hit && hit.blob instanceof Blob && showable(hit.blob.type) && hit.blob.size <= MAX_BYTES) {
        return this.remember(k, { picture: hit.blob, at: hit.fetchedAt })
      }
      const blob = await download(url).catch(() => null)
      const at = Date.now()
      if (blob) await this.save({ address: who, url, blob, fetchedAt: at })
      return this.remember(k, { picture: blob, at })
    })
  }

  private remember(k: string, entry: Entry): Picture {
    this.ready.delete(k)
    this.ready.set(k, entry)
    // Recount this small bounded cache on insertion instead of maintaining
    // another mutable byte counter alongside the entries.
    let bytes = 0
    for (const [key, value] of this.ready) {
      if (!fresh(value)) this.ready.delete(key)
      else bytes += size(value.picture)
    }
    for (const [key, value] of this.ready) {
      if (this.ready.size <= MAX_ENTRIES && bytes <= MAX_CACHED_BYTES) break
      this.ready.delete(key)
      bytes -= size(value.picture)
    }
    return entry.picture
  }
}

/**
 * Check the declared length, then cancel if received chunks exceed MAX_BYTES.
 * Oversized responses are never assembled into a blob, even without a length.
 * Throws on network failure; returns `false` for a refusal.
 */
async function download(url: string): Promise<Blob | false> {
  const res = await fetch(url, { mode: 'cors', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(TIMEOUT_MS) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const type = res.headers.get('content-type') ?? ''
  if (!showable(type)) {
    await res.body?.cancel().catch(() => {})
    return REFUSED
  }
  const bytes = await responseBytes(res, MAX_BYTES).catch((error) => {
    if (error instanceof ResponseTooLarge) return null
    throw error
  })
  if (!bytes) return REFUSED
  return new Blob([bytes], { type: type.split(';')[0].trim().toLowerCase() })
}

export const avatars = new Avatars()
