<script lang="ts">
  // How an author is written: the verified name when there is one, otherwise
  // the shortened address. The full address is always a hover away, and on
  // the profile page; a name is a hint, not an identity.
  import { shortAddress } from '../lib/format'
  import { names } from '../lib/names.svelte'

  let { address }: { address: string } = $props()
  const label = $derived(names.lookup(address)?.name)
</script>

<span class="name" title={label ? label + ' · ' + address : address}>{label ?? shortAddress(address)}</span>
