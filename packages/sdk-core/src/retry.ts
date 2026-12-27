/** The first retry comes after about a second. Each one after it waits twice as long. */
const FIRST_DELAY_MS = 1000
const LONGEST_DELAY_MS = 60_000
/** The longest `Retry-After` we honour, so a bad header cannot stop sending for good. */
const LONGEST_RETRY_AFTER_MS = 10 * 60_000

/** How long to wait after this many failures in a row. */
export function backoff(failures: number): number {
  const ceiling = Math.min(LONGEST_DELAY_MS, FIRST_DELAY_MS * 2 ** (failures - 1))
  // Half of it is random, so many clients do not retry at the same moment.
  return Math.round(ceiling / 2 + (Math.random() * ceiling) / 2)
}

/** What a `Retry-After` header asks for, in milliseconds from now. It holds seconds or a date. */
export function retryAfter(response: Response): number | undefined {
  const header = response.headers.get('Retry-After')
  if (!header) return undefined
  const seconds = Number(header)
  const delay = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now()
  if (!Number.isFinite(delay)) return undefined
  return Math.min(Math.max(delay, 0), LONGEST_RETRY_AFTER_MS)
}

export type Timer = ReturnType<typeof setTimeout>

/** A timer that does not keep a Node process alive: `shutdown` is how to send what is left. */
export function startTimer(action: () => void, delay: number): Timer {
  const timer = setTimeout(action, delay)
  // In a browser it is a number, which has no `unref`.
  ;(timer as { unref?: () => void }).unref?.()
  return timer
}
