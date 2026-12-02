<script lang="ts">
  import { loadingDelay } from './loading-delay.svelte'

  /** `inline` sits in a line of text, such as a card body still loading, and keeps that line's height. */
  let { label, overlay = false, inline = false, waited }: {
    label: string
    overlay?: boolean
    inline?: boolean
    /** A caller that loads in stages shares one clock across them. */
    waited?: () => boolean
  } = $props()
  const local = loadingDelay(() => waited ? null : true)
  const visible = $derived(waited ? waited() : local())
</script>

<svelte:element this={inline ? 'span' : 'p'} class="loading" class:inline class:overlay
  class:working={visible} role={visible ? 'status' : undefined} aria-hidden={!visible}>
  <span class="spinner" aria-hidden="true"></span>{#if visible}<span class="visually-hidden">{label}</span>{/if}
</svelte:element>

<style>
  .loading { margin: 1rem 0; width: 100%; text-align: center; color: var(--accent); }
  .loading .spinner { width: 1rem; height: 1rem; margin: 0; border-radius: 0; }
  .overlay { position: absolute; top: 1rem; left: 0; margin: 0; }
  .inline { display: inline-block; margin: 0; width: auto; text-align: left; }
</style>
