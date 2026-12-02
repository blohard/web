/**
 * Wait 300 ms for one operation; pass null while idle. Keep the same identity
 * across loading stages, so preparing cards does not restart a page's delay.
 * The first operation may inherit a running clock. Each later operation waits anew.
 */
export function loadingDelay(identity: () => unknown | null, opening?: () => boolean): () => boolean {
  // A fresh token also distinguishes A -> B -> A, and repeated paging reads.
  const key = $derived(identity())
  const operation = $derived(key === null ? null : {})
  let takeOpening = !!opening
  let inherited = $state.raw<typeof operation>(null)
  let elapsed = $state.raw<typeof operation>(null)
  $effect(() => {
    const current = operation
    if (!current) return
    if (takeOpening) {
      takeOpening = false
      inherited = current
      return
    }
    const timer = setTimeout(() => { elapsed = current }, 300)
    return () => clearTimeout(timer)
  })
  return () => operation !== null && (opening && inherited === operation ? opening() : elapsed === operation)
}
