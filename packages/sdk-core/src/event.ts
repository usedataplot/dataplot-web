import type { EVENT_LIMITS } from '@dataplot/protocol'
import { uuid } from './uuid.ts'

// Types only from the contract's main entry: importing its values would bring Zod into the bundle.
// `satisfies` keeps these numbers equal to the contract's at compile time.
export const LIMITS = {
  eventBytes: 32 * 1024,
  bodyBytes: 1024 * 1024,
  batchEvents: 500,
  nameLength: 200,
} as const satisfies Pick<
  typeof EVENT_LIMITS,
  'eventBytes' | 'bodyBytes' | 'batchEvents' | 'nameLength'
>
/** Room for `sent_at` and the comma between events, when estimating a request's size. */
export const EVENT_OVERHEAD_BYTES = 64
const DESCRIPTION_LENGTH = 500

export type Properties = Record<string, unknown>

interface EventDetails {
  /** What people in your team read in DataPlot, like `Checkout completed`. */
  name?: string
  /** What it means and when it is sent. Shown in the event catalog. */
  description?: string
  properties?: Properties
}
/**
 * An event with a name and a description for people. `id` is what stays the same when you rename
 * it. Without one it is made from the name: `Checkout completed` becomes `checkout_completed`.
 */
export type EventInfo =
  | (EventDetails & { id: string })
  | (EventDetails & { id?: string; name: string })

/** An event as it waits to be sent: `sent_at` is set on each attempt. */
export interface QueuedEvent {
  event_id: string
  event: string
  anonymous_id?: string
  user_id?: string
  timestamp: string
  properties?: Properties
  context: Properties
}

export type Log = (...args: unknown[]) => void

function isPlainObject(value: unknown): value is Properties {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/** Bytes in UTF-8. Not every React Native has an encoder. */
export function byteLength(text: string): number {
  let bytes = 0
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4
  }
  return bytes
}

/** `Checkout completed!` → `checkout_completed`. Letters of any language stay. */
const toId = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '_')
    .replace(/^_+|_+$/g, '')

const text = (value: unknown, length: number) =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, length) : undefined

/** What `track` was called with, or undefined if that cannot be an event. */
export function readEvent(event: string | EventInfo, properties: Properties | undefined) {
  const info = (typeof event === 'string' ? { id: event } : event) as Partial<EventDetails> & {
    id?: string
  }
  const name = text(info?.name, LIMITS.nameLength)
  const id = info?.id ?? (name && toId(name))
  if (typeof id !== 'string' || !id.trim() || id.length > LIMITS.nameLength) return undefined
  const description = text(info.description, DESCRIPTION_LENGTH)
  return {
    id,
    properties: properties ?? info.properties,
    // In the context, as they describe the event and are not among what happened.
    context: {
      ...(name ? { event_name: name } : {}),
      ...(description ? { event_description: description } : {}),
    },
  }
}

/**
 * Copied now, so later changes by the caller are not sent (and Dates become strings).
 * Undefined if they cannot be sent at all, and null if there are none.
 */
export function copyProperties(name: string, properties: unknown, log: Log) {
  if (properties === undefined || properties === null) return null
  if (!isPlainObject(properties)) {
    log(`dropped the properties of ${name}: they are not a plain object`)
    return null
  }
  try {
    return JSON.parse(JSON.stringify(properties)) as Properties
  } catch (error) {
    log(`dropped ${name}: its properties cannot be sent as JSON`, error)
    return undefined
  }
}

/** The event, ready to be sent, or undefined if it is too large. */
export function makeEvent(
  fields: {
    event: string
    anonymousId?: string | undefined
    userId?: string | undefined
    timestamp: string
    properties: Properties | null
    context: Properties
  },
  log: Log,
): QueuedEvent | undefined {
  const event: QueuedEvent = {
    event_id: uuid(),
    event: fields.event,
    ...(fields.anonymousId ? { anonymous_id: fields.anonymousId } : {}),
    ...(fields.userId ? { user_id: fields.userId } : {}),
    timestamp: fields.timestamp,
    ...(fields.properties ? { properties: fields.properties } : {}),
    context: fields.context,
  }
  if (byteLength(JSON.stringify(event)) + EVENT_OVERHEAD_BYTES > LIMITS.eventBytes) {
    log(`dropped ${fields.event}: it is larger than ${LIMITS.eventBytes} bytes`)
    return undefined
  }
  return event
}
