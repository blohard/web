/** Schedule one attempt and return its cancellation function. */
export type Schedule = (work: () => void, delay: number) => () => void

export const later: Schedule = (work, delay) => {
  const timer = setTimeout(work, delay)
  return () => clearTimeout(timer)
}
