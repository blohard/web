import { loadingDelay } from '../../loading-delay.svelte'
export { flushSync } from 'svelte'

export function spinner(opening?: () => boolean) {
  let input = $state.raw<{ key: string | null }>({ key: null })
  let ready: () => boolean
  const stop = $effect.root(() => { ready = loadingDelay(() => input.key, opening) })
  return { set(value: string | null) { input = { key: value } }, get ready() { return ready() }, stop }
}
