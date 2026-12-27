import type { Properties } from './event.ts'
import type { SafeStorage } from './storage.ts'
import { uuid } from './uuid.ts'

const SESSION_KEY = 'dataplot:session'
/** A visit ends after this long without an event. */
const SESSION_MS = 30 * 60_000

interface Session {
  id: string
  /** When its latest event was, in milliseconds. */
  last: number
  /** What brought them here. It counts for the whole visit. */
  campaign?: Properties
}

/** The visit an event at `now` belongs to, as context: its ID, and the campaign that started it. */
export function continueSession(
  storage: SafeStorage,
  now: number,
  campaign: Properties,
): Properties {
  const found = storage.read<Session>(SESSION_KEY)
  const isOver = typeof found?.last !== 'number' || now - found.last > SESSION_MS
  const session: Session = isOver ? { id: uuid(), last: now } : { ...found, last: now }
  if (Object.keys(campaign).length > 0) session.campaign = campaign
  storage.write(SESSION_KEY, session)
  return { ...session.campaign, session_id: session.id }
}

export const endSession = (storage: SafeStorage): void => storage.remove(SESSION_KEY)
