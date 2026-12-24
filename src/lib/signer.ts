// A wallet client that signs as the account this page shows as connected, or
// refuses. Some wallets sign from whichever account is active in the wallet
// without announcing a switch; a write from the wrong account either fails
// on-chain or lands somewhere unintended. The check runs in the transport,
// immediately before each signing request is forwarded, so an account that
// moves while a gas estimate or a nonce is being awaited is still caught.
// Best effort: the wallet is asked, and the chain remains the enforcement.
import { sameAddress } from './format'
import type { Address } from 'viem'
import type { ChainInfo, Eip1193Provider } from './types'
import { withTimeout } from '../shared/with-timeout'

const SIGNING = new Set([
  'eth_sendTransaction', 'wallet_sendTransaction', 'eth_signTransaction', 'eth_sign', 'personal_sign',
  'eth_signTypedData', 'eth_signTypedData_v3', 'eth_signTypedData_v4',
])

/** Throws unless the wallet's active account is `account`. */
export async function assertActive(provider: Eip1193Provider, account: Address): Promise<void> {
  const accounts = await withTimeout(provider.request({ method: 'eth_accounts' }), 6000,
    () => new Error('the wallet account check timed out. try again'))
  const active = Array.isArray(accounts) && typeof accounts[0] === 'string' ? accounts[0] : null
  if (active === null) throw new Error('the wallet reports no connected account. unlock or reconnect it and try again')
  if (!sameAddress(active, account)) {
    throw new Error('the wallet is set to a different account than the one connected here. switch accounts in the wallet or reconnect')
  }
}

// Quick reads, including viem's own pre-send reads, cannot hold an action open.
// Interactive approval methods deliberately have no timer.
const QUICK_READS = new Set(['eth_chainId', 'eth_accounts', 'eth_blockNumber', 'eth_call',
  'eth_getCode', 'eth_getTransactionCount', 'eth_getTransactionReceipt', 'eth_estimateGas',
  'eth_gasPrice', 'eth_maxPriorityFeePerGas', 'eth_feeHistory', 'eth_getBlockByNumber'])

// A bundled wallet knows when it is about to broadcast. Only a locally registered
// provider can defer the recovery marker past its balance and approval checks.
type LocalSend = (args: Parameters<Eip1193Provider['request']>[0], beforeBroadcast: () => Promise<void>) => Promise<unknown>
export const localSend = new WeakMap<Eip1193Provider, LocalSend>()

// Some bundled wallets need a window opened by the reader's post tap.
// The returned cleanup also runs when a check fails before signing.
export const localPost = new WeakMap<Eip1193Provider, (key: string) => () => void>()

// Setting up a local account includes writing down and verifying a backup.
export const localSetupTimeoutMs = 10 * 60_000

/** `provider`, with bounded reads and every signing request checked against `account` first. */
export function guarded(provider: Eip1193Provider, account: Address, beforeSend?: () => Promise<void>): Eip1193Provider {
  return {
    ...provider,
    request: async (args) => {
      if (SIGNING.has(args.method)) await assertActive(provider, account)
      if (beforeSend && (args.method === 'eth_sendTransaction' || args.method === 'wallet_sendTransaction')) {
        const send = localSend.get(provider)
        if (send) return send(args, beforeSend)
        // External wallets may broadcast as soon as they receive the request.
        await beforeSend()
      }
      const work = provider.request(args)
      return QUICK_READS.has(args.method)
        ? withTimeout(work, 6000, () => new Error('the wallet read timed out. try again'))
        : work
    },
  }
}

/** A wallet client for `account`, loaded on first use, whose every signing request is checked by `guarded`. */
export async function signerFor(provider: Eip1193Provider, account: Address, chain: ChainInfo, beforeSend?: () => Promise<void>) {
  const { walletClient } = await import('./wallet-client')
  return walletClient(guarded(provider, account, beforeSend), account, chain)
}
