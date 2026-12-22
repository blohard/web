<script lang="ts">
  import { untrack, type Snippet } from 'svelte'
  import { firstDisplay, inPostList } from '../../shared/post-list.svelte'
  import { router } from '../navigation/router.svelte'
  import { pictureChoice } from '../navigation/visit-pictures'
  import Loading from '../../shared/Loading.svelte'
  import { Resource } from '../../shared/resource.svelte'
  import { PreviewQueueFull, linkPreviews, type PreviewLink, type PreviewPost } from './link-preview'
  import { inCuratedStream, opensPictures } from './record-images'

  let { link, post, author, fallback }: { link: PreviewLink; post?: PreviewPost; author: string; fallback?: Snippet<[boolean]> } = $props()
  const listed = inPostList()
  const curatedStream = inCuratedStream()
  const visit = untrack(() => router.visit)
  const url = $derived(link.url)
  const metadata = new Resource<Awaited<ReturnType<typeof linkPreviews.read>>>()
  const destination = $derived(new URL(url))
  const domain = $derived(destination.hostname)
  let chosen = $state<boolean | null>(null)
  let failedImage = $state(false)
  let loadedImage = $state(false)
  const value = $derived(metadata.value(url))
  const choice = $derived(post && value?.image
    ? pictureChoice(visit, curatedStream, `${post.chain}/${post.id}/thumbnail/${value.image}`) : undefined)
  const open = $derived(chosen ?? choice?.open ?? (!!link.localPath || opensPictures(author, curatedStream)))
  $effect(() => choice?.mount(() => open && !failedImage))
  function toggleImage() {
    chosen = !open
    choice?.choose(chosen)
    if (chosen) failedImage = false
  }
  // A fast miss leaves just the original post. Give the lookup a small head
  // start in parallel with the other rows, never the full network timeout.
  let reserved = $state(false)
  firstDisplay(() => !metadata.pending || reserved)
  $effect(() => {
    if (!listed || !metadata.pending) return
    const timer = setTimeout(() => { reserved = true }, 120)
    return () => clearTimeout(timer)
  })
  let retry = $state(0)
  const busy = $derived(metadata.failure(url)?.cause instanceof PreviewQueueFull)
  $effect(() => {
    void retry
    const shown = link, from = post, key = url
    return untrack(() => metadata.watch(linkPreviews.read(shown, from), key))
  })
</script>

<!-- After reveal, even a miss has a useful destination. A local quote can
     replace it in the same space once the quoted post becomes available. -->
{#if value || metadata.pending || reserved}
  {@const missing = !value && !metadata.pending}
  <aside class="preview-frame" class:link-preview={!missing} aria-label={missing ? 'link' : 'link preview'} aria-busy={metadata.pending}>
    <a class="text" href={url} target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">
      <!-- The arrow marks a card that leads off this site; a string keeps its space, which Svelte trims from text. -->
      <span class="domain small">{domain}{#if !link.localPath}<span aria-hidden="true">{' ↗'}</span>{/if}</span>
      <span class="title">{value ? value.title || domain : missing ? destination.origin + destination.pathname : ''}</span>
      <span class="description small dim">{value ? value.description || 'open link' : missing ? 'open link' : ''}</span>
    </a>
    <div class="thumbnail">
      <div class="picture">
        {#if value?.image && open}
          {#if failedImage}
            <span class="small dim">image unavailable</span>
          {:else}
            <!-- Under the image, which covers it as it arrives. -->
            {#if !loadedImage && (!listed || chosen === true)}<div class="image-wait"><Loading label="loading image…" /></div>{/if}
            <a href={url} target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">
              <img src={value.image} alt="" loading="lazy" referrerpolicy="no-referrer" onload={() => { loadedImage = true }} onerror={() => { failedImage = true }} />
            </a>
          {/if}
        {/if}
      </div>
      {#if value?.image}
        <!-- One button both shows and hides, so focus stays on it: while the image is hidden it fills the square. -->
        <button class="small" class:reveal={!open} class:media-dismiss={open} aria-label={open ? 'hide image' : 'show image'} type="button" onclick={toggleImage}>{open ? 'hide' : 'show image'}</button>
      {/if}
    </div>
    {#if missing && fallback}
      <div class="replacement">{@render fallback(true)}</div>
    {/if}
  </aside>
{:else if busy}
  <div class="small dim">
    preview queue is full <button class="small" type="button" onclick={() => retry++}>try preview again</button>
  </div>
{:else if metadata.result?.key === url || metadata.failure(url)}
  {@render fallback?.(false)}
{/if}

<style>
  /* Like quotes, link cards use a tinted background. On a tinted post,
     such as a thread's focused one, they take the page colour instead (app.css). */
  .preview-frame { position: relative; display: grid; grid-template-columns: minmax(0, 1fr) min(30%, 8rem); margin: .6rem 0; border: 1px solid var(--border); border-radius: .4rem; overflow: hidden; background: var(--tint); }
  .replacement { position: absolute; inset: 0; overflow: auto; }
  .replacement:empty { display: none; }
  .replacement :global(.quote) { margin: 0; min-height: 100%; border: 0; }
  .preview-frame:has(.replacement:not(:empty)) > :is(.text, .thumbnail) { visibility: hidden; }
  .text { display: block; padding: .6rem .8rem; color: inherit; text-decoration: none; }
  .domain { display: block; height: 1.5em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--accent); }
  .title, .description { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; line-height: 1.5; height: 3em; }
  .title { font-weight: bold; }
  /* The reveal button shares the image square; dismissing needs no extra row. */
  .thumbnail { display: grid; place-items: center; padding: .6rem .6rem .6rem 0; align-self: center; min-width: 0; }
  .thumbnail > button { white-space: normal; line-height: 1.2; }
  /* Transparent, so the square kept for an image is no empty box on a card without one. */
  .picture { grid-area: 1 / 1; width: 100%; aspect-ratio: 1; overflow: hidden; display: grid; place-items: center; }
  .picture span { text-align: center; font-size: .7rem; }
  .picture a { grid-area: 1 / 1; width: 100%; height: 100%; min-height: 0; }
  .picture img { display: block; width: 100%; height: 100%; object-fit: contain; }
  .image-wait { grid-area: 1 / 1; }
  /* While the image is hidden, its button moves up into the square as a dashed box, and pressing anywhere in it shows the image.
     Its dashes are dim, not the border colour, which nearly vanishes on the card's tint. */
  .reveal { grid-area: 1 / 1; place-self: stretch; padding: .3rem; border: 1px dashed var(--dim); border-radius: .3rem; }
  .reveal::before, .reveal::after { content: none; }
  .reveal:hover { border-color: var(--accent); }
</style>
