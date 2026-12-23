<script lang="ts">
  import type { ChainInfo } from '../../lib/types'
  import type { KeyActivity } from './key-activity'
  import { href } from '../navigation/router.svelte'
  import { fullTime, shortAddress, timeAgo } from '../../lib/format'
  import { transactionUrl } from '../../lib/chains'
  import Avatar from '../../components/Avatar.svelte'
  import Name from '../../components/Name.svelte'
  let { event, chain }: { event: KeyActivity; chain: ChainInfo } = $props()
  const actor = $derived(event.kind === 'activation' ? event.creator : event.kind === 'purchase' ? event.buyer : event.from)
  const transaction = $derived(transactionUrl(chain, event.transaction))
</script>
<div class="key-activity">
  <a class="profile" href={href.user(chain.id, actor)} title={actor} aria-label="view profile of {shortAddress(actor)}">
    <Avatar address={actor} size={32} />
  </a>
  <div>
    <a class="activity-link" class:long={event.kind !== 'purchase'} href={href.userKeys(chain.id, event.creator)}>
      {#if event.kind === 'activation'}
        <span><Name address={actor} /> just activated account keys{event.amount ? ' ' : '!'}</span>{#if event.amount > 0}<span class="purchase">and bought {event.amount.toLocaleString()} of their own keys!</span>{/if}
      {:else}
        <span><Name address={actor} /> just {event.kind === 'purchase' ? 'bought' : 'transferred'} {event.amount.toLocaleString()} of{' '}</span>
        <span><Name address={event.creator} />'s keys{event.kind === 'purchase' ? '!' : ' '}</span>
        {#if event.kind === 'transfer'}<span>to <Name address={event.to} />!</span>{/if}
      {/if}
    </a>
    <p class="small dim"><time datetime={new Date(event.timestamp * 1000).toISOString()} title={fullTime(event.timestamp)}>{timeAgo(event.timestamp)}</time>
      {#if transaction} · <a class="transaction" href={transaction} target="_blank" rel="noopener noreferrer">transaction</a>{/if}
    </p>
  </div>
</div>
<style>
  .key-activity { position: relative; display: flex; gap: .75rem; padding: 1rem; border-bottom: 1px dashed var(--border); }
  /* Give each part its own line on phones. A resolving name only changes
     the space it uses within its line, never the number of lines. */
  .key-activity > div { min-width: 0; flex: 1; container-type: inline-size; }
  .activity-link { color: inherit; display: flex; }
  .activity-link > span { display: flex; white-space: pre; min-width: 0; }
  .activity-link :global(.name) { overflow: hidden; text-overflow: ellipsis; }
  .activity-link > .purchase { white-space: normal; }
  @container (width < 60ch) {
    .activity-link { flex-direction: column; }
  }
  @container (width < 38ch) {
    .long > span:first-child { display: block; white-space: normal; }
    .long > span:first-child :global(.name) { display: block; white-space: nowrap; }
  }
  .activity-link::after { content: ''; position: absolute; inset: 0; }
  .activity-link:focus-visible::after { outline: 2px solid var(--accent); outline-offset: -2px; }
  .profile { display: flex; align-self: flex-start; }
  .profile, .transaction { position: relative; z-index: 1; }
  .small { margin: .3rem 0 0; }
</style>
