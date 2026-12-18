import type { Address } from 'viem'
import * as api from '../../lib/api'
import { gates } from '../../lib/gates.svelte'
import { sameAddress } from '../../lib/format'
import { trackedChanges } from '../../lib/tracked-changes.svelte'
import type { ChainInfo } from '../../lib/types'

const key = (chain: ChainInfo, account: Address) => `${chain.id}/${chain.contract.toLowerCase()}/${account.toLowerCase()}`

/**
 * An account's own writes: its author gate, its blocklist and the lists it
 * edits. One at a time; one whose receipt never came is kept, and no other is
 * sent for the account until a check finds its outcome or the reader clears it.
 */
export const accountActions = trackedChanges<Address>('account-change', key, {
  busy: 'a change to your account is still pending',
  unsettled: 'an earlier change to your account may still land. check it before making another',
}, (chain, account, receipt) => {
  const event = receipt.events.find((e) => e.kind === 'author_gate' && sameAddress(e.author, account))
  if (event?.kind === 'author_gate') gates.settleAuthor(chain, account, event.new, { block: api.integer(receipt.block), index: event.position.log })
})
