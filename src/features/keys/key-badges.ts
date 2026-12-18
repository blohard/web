import type { Address } from 'viem'
import { batch } from '../../shared/batch'
import { request } from '../../lib/api'
import { sameAddress } from '../../lib/format'
import { wireAddress, uint64, wireHash } from '../../shared/wire-values'
import { sharedRead } from '../../shared/shared-read'
import type { ChainInfo } from '../../lib/types'

/** How long a "not active" answer stands. A market activates once and never closes (AccountKeys.activate), so "active" stands for the session. */
const TTL = 5 * 60_000
const FAILURE_TTL = 5_000
const MAX_ENTRIES = 512

/** Display hints from the host index, never wallet RPC or permission checks. */
export class KeyBadges {
  private cache = new Map<string, { active: boolean | null; at: number }>()
  private flights = new Map<string, Promise<boolean | null>>()

  private grouped = batch<{ chain: ChainInfo; market: Address; address: Address }, boolean>(async asks => {
    const { chain, market } = asks[0].input
    const answer = await request<{
      market: unknown; active: unknown; checkpoint: { block: unknown; hash: unknown }
    }>(chain, 'key-activations', { accounts: asks.map(ask => ask.input.address) })
    if (!wireAddress(answer?.market) || !sameAddress(answer.market, market)
      || !uint64(answer.checkpoint?.block) || !wireHash(answer.checkpoint.hash)
      || !Array.isArray(answer.active) || answer.active.length !== asks.length
      || !answer.active.every(flag => typeof flag === 'boolean')) throw new Error('invalid key activations')
    for (const [i, ask] of asks.entries()) ask.resolve(answer.active[i])
  })

  read(chain: ChainInfo, market: Address, address: Address): Promise<boolean | null> {
    const group = `${chain.id}/${chain.contract}/${market}`.toLowerCase()
    const key = `${group}/${address.toLowerCase()}`
    const cached = this.cache.get(key)
    if (cached && (cached.active || Date.now() - cached.at < (cached.active === null ? FAILURE_TTL : TTL))) return Promise.resolve(cached.active)
    return sharedRead(this.flights, key, async () => {
      // A failed batch says nothing about activation. Back off briefly on new reads.
      const active = await this.grouped({ chain, market, address }, group).catch(() => null)
      this.cache.delete(key)
      this.cache.set(key, { active, at: Date.now() })
      while (this.cache.size > MAX_ENTRIES) this.cache.delete(this.cache.keys().next().value!)
      return active
    })
  }
}

export const keyBadges = new KeyBadges()
