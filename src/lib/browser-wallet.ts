import { getAddress, type Address } from 'viem'
import type { Eip1193Provider } from './types'

export type BrowserWallet = {
  id: `injected:${string}`
  name: string
  rdns: string
  provider: Eip1193Provider
}

/** Announcements are untrusted. Keep only bounded text and a provider, never icons or HTML. */
export function browserWallet(detail: unknown): BrowserWallet | undefined {
  try {
    const { info, provider } = detail as { info: Record<string, unknown>; provider: Eip1193Provider }
    const { uuid, name, rdns } = info
    if (typeof uuid !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(uuid) ||
        typeof name !== 'string' || !name.trim() || name.length > 80 || /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(name) ||
        typeof rdns !== 'string' || rdns.length > 253 || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(rdns) ||
        !provider || typeof provider.request !== 'function' || typeof provider.on !== 'function') return
    return { id: `injected:${uuid.toLowerCase()}`, name: name.trim(), rdns, provider }
  } catch {
    // Malformed events or throwing accessors must not break discovery.
    return
  }
}

// Only the browsing address belongs to this tab. Match the chosen wallet's
// preference across reloads, since the announcement UUID can change.
const TAB_ACCOUNT = 'blohard.wallet.tabAccount'

export function tabAccount(rdns: string | null): Address | null {
  try {
    // A new window can receive a copy of its opener's session storage.
    // Drop that copy so a later reload there cannot pick it up either.
    if (window.opener && (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming)?.type === 'navigate') {
      sessionStorage.removeItem(TAB_ACCOUNT)
      return null
    }
    const saved = JSON.parse(sessionStorage.getItem(TAB_ACCOUNT) ?? 'null')
    return saved?.rdns === rdns && typeof saved.account === 'string' ? getAddress(saved.account) : null
  } catch {
    return null
  }
}

export function rememberTabAccount(rdns: string | null, account: Address | null): void {
  try {
    if (account) sessionStorage.setItem(TAB_ACCOUNT, JSON.stringify({ rdns, account }))
    else sessionStorage.removeItem(TAB_ACCOUNT)
  } catch {
    // Browsing still works in memory when tab storage is unavailable.
  }
}
