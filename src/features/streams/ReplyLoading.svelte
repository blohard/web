<script lang="ts">
  import { untrack } from 'svelte'
  import Loading from '../../shared/Loading.svelte'

  let { onloading, waited }: {
    onloading?: (loading: boolean) => void
    /** A wait already running for the same operation, so a later loading step does not restart it. */
    waited: () => boolean
  } = $props()
  const report = untrack(() => onloading)
  $effect(() => {
    if (!waited() || !report) return
    report(true)
    return () => report(false)
  })
</script>

{#if !report}<Loading label="loading replies…" {waited} />{/if}
