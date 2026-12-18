import { Slots } from './slots.ts'

type Ask<Q, A> = {
  input: Q
  resolve: (value: A | PromiseLike<A>) => void
  reject: (error: unknown) => void
}

/**
 * Collect compatible cache misses until a slot opens. Each reader owns its
 * cache and validation. Keep multi-entry requests together at one checkpoint.
 */
export function batch<Q, A>(send: (asks: Ask<Q, A>[]) => Promise<void>,
  { weight = () => 1, concurrency = 2 }: { weight?: (input: Q) => number; concurrency?: number } = {}) {
  const slots = new Slots(concurrency)
  const queues = new Map<string, { asks: Ask<Q, A>[]; size: number }>()
  return (input: Q, group = ''): Promise<A> => {
    const size = weight(input)
    if (size > 50) return Promise.reject(new Error('at most fifty batch entries'))
    let queue = queues.get(group)
    if (!queue || queue.size + size > 50) {
      const asks: Ask<Q, A>[] = []
      queue = { asks, size: 0 }
      queues.set(group, queue)
      // Slots.run awaits even a free slot, so callers in this turn can join.
      void slots.run(() => {
        // A full batch may already have a successor in this group.
        if (queues.get(group)?.asks === asks) queues.delete(group)
        return send(asks)
      }).catch(error => {
        for (const ask of asks) ask.reject(error)
      })
    }
    queue.size += size
    const { asks } = queue
    return new Promise((resolve, reject) => asks.push({ input, resolve, reject }))
  }
}

/** Wake retries together so they enter the same batch. Leaving a card cancels its callback. */
export function sharedTimer() {
  // Allow one rendering turn's callbacks to join without shortening the wait.
  // Interleaved polling and backoff deadlines must not split one another.
  const groups = new Set<{ due: number; callbacks: Set<() => void> }>()
  return (work: () => void, ms: number) => {
    const due = Date.now() + ms
    for (const group of groups) {
      if (group.due < due || group.due > due + 100) continue
      group.callbacks.add(work)
      return () => { group.callbacks.delete(work) }
    }
    const group = { due: due + 100, callbacks: new Set([work]) }
    groups.add(group)
    setTimeout(() => {
      groups.delete(group)
      for (const callback of group.callbacks) callback()
    }, ms + 100)
    return () => { group.callbacks.delete(work) }
  }
}
