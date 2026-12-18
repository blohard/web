// Names are display hints. The host verifies and normalizes primary names;
// the client checks the response shape before displaying them.
import { batch, sharedTimer } from '../shared/batch'
import { sharedRead } from '../shared/shared-read'
import { getAddress } from 'viem'
import { avatars, isInlineAvatar, isInlineKey } from './avatars'
import { shortAddress } from './format'
import { ApiError, requestPath } from './api'
import { host } from './host.svelte'
import { readJSON, writeJSON } from './storage'

type NameEntry = {
  name: string | null
  source: 'ens' | 'basenames' | null
  /** HTTPS URL or the content hash of a separately cached inline picture. */
  avatar: string | null
  checkedAt: number
  error?: boolean
  /** A read behind the answer failed (the avatar, or ENS ahead of a basename): kept an hour, like a negative answer. */
  partial?: true
}

const KEY = 'blohard.names.v2'
const TTL_FOUND = 24 * 60 * 60_000
const TTL_NONE = 60 * 60_000
const RETRY_AFTER_ERROR = 5 * 60_000
/** Answers arriving within this wait are saved to browser storage together. */
const SAVE_DELAY = 1_000
/** Waits for a busy host or transient network failure, about 40 seconds in all. */
const RETRIES = [2000, 5000, 10_000, 20_000]
type Answer = Omit<NameEntry, 'checkedAt'>
type Waiting = { code: 'deferred' | 'pending' } | { code: 'visitor_read_limit'; retry_after: number }
const PAUSED = Symbol('paused')
/** A day only for a whole found name. */
const ttl = (entry: NameEntry) => entry.error ? RETRY_AFTER_ERROR : entry.name && !entry.partial ? TTL_FOUND : TTL_NONE
/** Where the name's own profile lives: the ENS app, or the Basenames site (which drops the `.base.eth` suffix). */
export function profileUrl(entry: NameEntry): string | null {
  if (!entry.name) return null
  if (entry.source === 'ens') return `https://app.ens.domains/${encodeURIComponent(entry.name)}`
  if (entry.source === 'basenames') return `https://www.base.org/name/${encodeURIComponent(entry.name.replace(/\.base\.eth$/i, ''))}`
  return null
}

/**
 * Accept only a well-formed answer. The host verifies each name and shows it
 * only in ENS's normalized spelling (host/src/names.rs), so a lookalike never
 * reaches here and the page does not carry the normalization tables.
 */
export function checkedName(value: Omit<NameEntry, 'checkedAt'>, stored = false): Omit<NameEntry, 'checkedAt'> {
  if (value.name === null) return { name: null, source: null, avatar: null }
  if (typeof value.name !== 'string' || new TextEncoder().encode(value.name).length > 255
    || !['ens', 'basenames'].includes(value.source ?? '')
    || (value.source === 'basenames' && !value.name.endsWith('.base.eth'))) throw new Error('invalid verified name')
  let avatar: string | null = null
  // A host can supply bytes, never a reference to a local cache entry.
  if (typeof value.avatar === 'string' && (stored ? isInlineKey(value.avatar) : isInlineAvatar(value.avatar))) {
    avatar = value.avatar
  } else if (typeof value.avatar === 'string' && value.avatar.length <= 2100) {
    try {
      // Plain https only: no credentials or port to carry to the owner's server.
      const url = new URL(value.avatar)
      if (url.protocol === 'https:' && !url.username && !url.password && !url.port) avatar = value.avatar
    } catch { /* No usable avatar. */ }
  }
  return { name: value.name, source: value.source, avatar, ...(value.partial === true ? { partial: true as const } : {}) }
}

/** Bound persisted addresses and serialized storage, with newest answers first. */
export function pruneNames(entries: Record<string, NameEntry>, now = Date.now()): Record<string, NameEntry> {
  const kept: Record<string, NameEntry> = {}
  let bytes = 2, count = 0
  for (const [key, entry] of Object.entries(entries).sort((a, b) => (b[1]?.checkedAt ?? 0) - (a[1]?.checkedAt ?? 0))) {
    if (!entry || entry.error || !Number.isFinite(entry.checkedAt) || entry.checkedAt > now
      || now - entry.checkedAt >= ttl(entry) || !/^0x[0-9a-f]{40}$/.test(key)) continue
    let value: NameEntry
    try { value = { ...checkedName(entry, true), checkedAt: entry.checkedAt } } catch { continue }
    const size = JSON.stringify([key, value]).length * 2
    if (count >= 512 || bytes + size > (1 << 20)) break
    kept[key] = value
    bytes += size; count++
  }
  return kept
}

/** Into `into`, every answer of `from` newer than the one it holds: tabs save and hear each other in any order. */
function mergeNewest(into: Record<string, NameEntry>, from: Record<string, NameEntry>): Record<string, NameEntry> {
  for (const [k, entry] of Object.entries(from)) {
    const held = into[k]
    if (held && held.checkedAt > entry.checkedAt) continue
    if (held && held.checkedAt === entry.checkedAt && held.name === entry.name && held.source === entry.source
      && held.avatar === entry.avatar && held.partial === entry.partial && held.error === entry.error) continue
    into[k] = entry
  }
  return into
}

class Names {
  entries = $state<Record<string, NameEntry>>(pruneNames(readJSON<Record<string, NameEntry>>(KEY, {})))
  private inflight = new Map<string, Promise<void>>()
  private wake = sharedTimer()
  private gettingOne = false
  private pausedUntil = 0
  /** Answers not yet saved, and the timer that saves them together. */
  private unsaved: Record<string, NameEntry> = {}
  private saving: ReturnType<typeof setTimeout> | null = null

  constructor() {
    // Another tab's lookups are as good as ours: adopt them instead of asking
    // again, so every tab shows the same names and pictures.
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', (e) => {
        if (e.key === KEY) this.adopt(pruneNames(readJSON<Record<string, NameEntry>>(KEY, {})))
      })
    }
  }

  /** The name to show for an address, or its short form while none is known. */
  display(address: string): string {
    return this.lookup(address)?.name ?? shortAddress(address)
  }

  /** What is known for an address; starts a lookup when nothing fresh is cached. */
  lookup(address: string): NameEntry | undefined {
    const k = address.toLowerCase()
    const e = this.entries[k]
    if (e && Date.now() - e.checkedAt < ttl(e)) return e
    if (host.status?.gateway?.names) void this.resolve(k).catch(() => { /* A full queue can be tried on the next display read. */ })
    return e
  }

  /** The fresh name already known for an address, without asking the host. */
  known(address: string): string | undefined {
    const e = this.entries[address.toLowerCase()]
    return e && !e.error && Date.now() - e.checkedAt < ttl(e) ? e.name ?? undefined : undefined
  }

  /** A profile name can help discover sponsorship, but never proves ownership. */
  async hint(address: string): Promise<string | undefined> {
    const k = address.toLowerCase()
    const cached = this.entries[k]
    // A display lookup's failure keeps its cooldown for display only; this
    // check asks again, sharing any lookup in flight and the host's pause.
    if (cached && !cached.error && Date.now() - cached.checkedAt < ttl(cached)) return cached.name ?? undefined
    if (!host.status?.gateway?.names) return undefined
    await this.resolve(k)
    if (this.entries[k]?.error) throw new Error('could not look up your name to check free posting')
    return this.entries[k]?.name ?? undefined
  }

  /** A missing inline image can only be recovered from the owner's name record. */
  async refillAvatar(address: string, key: string) {
    const k = address.toLowerCase(), entry = this.entries[k]
    if (host.status?.gateway?.names && entry?.avatar === key && !entry.error) await this.resolve(k)
  }

  private resolve(k: string): Promise<void> {
    // A cold page queues names instead of flooding the host. Duplicate cards
    // already share inflight; cap the queue as well as the two active requests.
    const existing = this.inflight.get(k)
    if (existing) return existing
    if (this.inflight.size >= 512) return Promise.reject(new Error('could not look up your name to check free posting'))
    return sharedRead(this.inflight, k, () => this.fetch(k))
  }

  private grouped = batch<{ address: string; poll: boolean }, Answer | Waiting | typeof PAUSED>(async asks => {
    if (this.pausedUntil > Date.now()) {
      for (const ask of asks) ask.resolve(PAUSED)
      return
    }
    // Only one GET may wait for a lookup. Keep the other slot available
    // for batches and polls, even when just one address remains.
    const single = asks.length === 1 && !asks[0].input.poll && !this.gettingOne
    try {
      if (single) {
        this.gettingOne = true
        asks[0].resolve(await requestPath<Answer>(`/api/names/${asks[0].input.address}`))
        return
      }
      const results = await requestPath<unknown>('/api/names', { accounts: asks.map(a => a.input.address) })
      if (!Array.isArray(results) || results.length !== asks.length) throw new Error('incomplete name batch')
      for (const [i, ask] of asks.entries()) {
        const item = results[i]
        if (item?.code === 'host_busy' || item?.code === 'name_unavailable') ask.reject(new ApiError(503, item.code))
        else ask.resolve(item)
      }
    } catch (error) {
      // Publish a visitor-wide HTTP pause before another batch takes this slot.
      if (error instanceof ApiError && error.status === 429) {
        this.pausedUntil = Math.max(this.pausedUntil, Date.now() + Math.max(2000, Math.min(error.retryAfter ?? 0, 30_000)))
      }
      throw error
    } finally {
      if (single) this.gettingOne = false
    }
  })

  private wait(ms: number) {
    return new Promise<void>(resolve => this.wake(resolve, ms))
  }

  private async read(address: string): Promise<Answer> {
    const deadline = Date.now() + 60_000
    let polls = 0, failures = 0
    while (Date.now() < deadline) {
      const pause = this.pausedUntil - Date.now()
      if (pause > 0) {
        await this.wait(pause)
        continue
      }
      try {
        const answer = await this.grouped({ address, poll: polls > 0 })
        if (answer === PAUSED) continue
        if (!answer || typeof answer !== 'object') throw new Error('invalid name result')
        if (!('code' in answer)) return checkedName(answer)
        // Waiting for an unfinished lookup consumes no retry and holds no HTTP slot.
        polls++
        if (answer.code === 'pending' || answer.code === 'deferred') {
          // The shared timer adds a 100 ms collection window to each wait.
          await this.wait(polls <= 6 ? 75 : polls <= 12 ? 300 : 900)
        } else if (answer.code === 'visitor_read_limit' && Number.isInteger(answer.retry_after)) {
          const wait = Math.max(2000, Math.min(answer.retry_after * 1000, 30_000))
          await this.wait(wait)
        } else throw new Error('invalid name result')
      } catch (error) {
        if (!(error instanceof ApiError) || ![0, 429, 500, 502, 503, 504].includes(error.status) || failures >= RETRIES.length) throw error
        const wait = Math.max(RETRIES[failures++]!, Math.min(error.retryAfter ?? 0, 30_000))
        await this.wait(wait)
      }
    }
    throw new Error('name lookup timed out')
  }

  private async fetch(k: string) {
    let entry: NameEntry = { name: null, source: null, avatar: null, checkedAt: Date.now() }
    try {
      const found = await this.read(getAddress(k).toLowerCase())
      if (found.avatar?.startsWith('data:')) found.avatar = avatars.storeInline(k, found.avatar)
      entry = { ...found, checkedAt: Date.now() }
    } catch {
      // A failed check is not evidence that a known name or avatar disappeared.
      // Keep it for display, but never treat it as an ownership check.
      entry = { ...(this.entries[k] ?? entry), error: true, checkedAt: Date.now() }
    }
    // Only this name's readers redraw; the save waits for others arriving with it.
    this.entries[k] = entry
    this.unsaved[k] = entry
    this.saving ??= setTimeout(() => this.save(), SAVE_DELAY)
  }

  /** Another tab's saved answers, where they are newer than this tab's. */
  adopt(saved: Record<string, NameEntry>) {
    mergeNewest(this.entries, saved)
  }

  /** One read, prune and write of browser storage for every answer since the last. */
  private save() {
    this.saving = null
    const batch = this.unsaved
    this.unsaved = {}
    // Another tab may have saved a newer answer while this batch waited.
    const saved = pruneNames(mergeNewest(readJSON<Record<string, NameEntry>>(KEY, {}), batch))
    if (!writeJSON(KEY, saved)) {
      // Retry with a smaller cache without touching drafts or preferences.
      writeJSON(KEY, Object.fromEntries(Object.entries(saved).slice(0, 64)))
    }
  }
}

export const names = new Names()
