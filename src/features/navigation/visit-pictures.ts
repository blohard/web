// Picture choices belong to a history entry. A thread also inherits pictures
// already displayed on the page that opened it, including those inside quotes.
import type { Visit } from './visits'

type Mode = 'automatic' | 'shown' | 'hidden'
type Choices = Map<string, Mode>
type Pictures = { saved: Choices; mounted: Set<(target: Choices) => void> }

const pictures = (visit: Visit) => visit.state<Pictures>('pictures',
  () => ({ saved: new Map(), mounted: new Set() }),
  view => ({ saved: new Map(view.saved), mounted: new Set() }))

/** Include the post and the exact record hash or thumbnail URL in the key.
 * Curated shares a Home visit with tabs that have different defaults. */
export function pictureChoice(visit: Visit, curated: boolean, key: string) {
  const { saved, mounted } = pictures(visit)
  const local = curated ? 'curated/' + key : key
  const initial = saved.get(local)
  return {
    open: initial && initial !== 'hidden',
    byReader: initial === 'shown',
    choose(open: boolean) { saved.set(local, open ? 'shown' : 'hidden') },
    mount(open: () => boolean) {
      const copy = (target: Choices) => {
        const mode = saved.get(local)
        if (mode && mode !== 'automatic') target.set(key, mode)
        else if (open()) target.set(key, 'automatic')
      }
      mounted.add(copy)
      return () => { mounted.delete(copy) }
    },
  }
}

/** Copy values only. Later changes on either page stay in that visit. */
export function inheritPictures(from: Visit, to: Visit) {
  const target = pictures(to).saved
  for (const copy of pictures(from).mounted) copy(target)
}
