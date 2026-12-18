/** Give each waiting request the next available slot, in arrival order. */
export class Slots {
  private active = 0
  private waiting: { start: () => void }[] = []

  readonly size: number
  constructor(size: number) { this.size = size }

  /** Hold a slot for one attempt. A retry waits outside the pool. */
  async run<T>(work: () => Promise<T>): Promise<T> {
    const release = await this.take()
    try { return await work() } finally { release() }
  }

  /** The way to give the slot back, or null when `signal` aborted first. */
  take(): Promise<() => void>
  take(signal: AbortSignal): Promise<(() => void) | null>
  take(signal?: AbortSignal): Promise<(() => void) | null> {
    if (signal?.aborted) return Promise.resolve(null)
    return new Promise((resolve) => {
      const entry = {
        start: () => {
          signal?.removeEventListener('abort', cancel)
          this.active++
          let released = false
          resolve(() => {
            if (released) return
            released = true
            this.active--
            this.waiting.shift()?.start()
          })
        },
      }
      const cancel = () => {
        const at = this.waiting.indexOf(entry)
        if (at >= 0) this.waiting.splice(at, 1)
        resolve(null)
      }
      if (this.active < this.size) entry.start()
      else {
        this.waiting.push(entry)
        signal?.addEventListener('abort', cancel, { once: true })
      }
    })
  }
}
