import { z } from 'zod'

// The event every SDK sends and the ingestion service accepts. The service, written in Go, has its
// own copy of these rules; `fixtures/events.json` is what keeps the two in step.

/**
 * Limits on what one event and one request may hold. The ingestion service has the
 * same numbers, and they may still change before 1.0.
 */
export const EVENT_LIMITS = {
  /** One event, as compact JSON. */
  eventBytes: 32 * 1024,
  /** One request body. Larger answers 413. */
  bodyBytes: 1024 * 1024,
  /** Events in one request. More answers 413. */
  batchEvents: 500,
  /** Events per second from one API key, once its burst is used up. More answers 429. */
  ratePerSecond: 1000,
  /** Events one API key may send at once after a quiet spell. */
  rateBurst: 10_000,
  /** Characters in an event name, a user ID or an anonymous ID. */
  nameLength: 200,
  /** Keys at the top level of `properties`. */
  properties: 255,
  /** How deeply `properties` may nest, counting itself as 1. */
  depth: 5,
  /** How old an event may be when it arrives, after clock correction. */
  maxAgeMs: 30 * 24 * 60 * 60 * 1000,
  /** How far into the future an event may be, after clock correction. */
  maxFutureMs: 60 * 60 * 1000,
} as const

/** Why an event was rejected. Stable: SDKs and people's code may match on them. */
export const REJECTION_CODES = [
  'not_an_object',
  'event_too_large',
  'invalid_event_id',
  'invalid_event',
  'invalid_user_id',
  'invalid_anonymous_id',
  'missing_identity',
  'invalid_timestamp',
  'timestamp_out_of_range',
  'invalid_sent_at',
  'invalid_properties',
  'too_many_properties',
  'properties_too_deep',
  'invalid_context',
] as const
export type RejectionCode = (typeof REJECTION_CODES)[number]

const id = z.string().min(1).max(EVENT_LIMITS.nameLength)
/**
 * RFC 3339 with seconds and a zone: `2026-12-23T10:00:00Z`, `2026-12-23T11:00:00.250+01:00`.
 * Stricter than `Date.parse`, which turns 30 February into 2 March.
 */
const RFC3339 =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,9})?(Z|[+-](\d{2}):(\d{2}))$/

export function isTimestamp(value: string): boolean {
  const match = RFC3339.exec(value)
  if (!match) return false
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ]
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate()
  const offsetOk = match[8] === 'Z' || (Number(match[9]) <= 23 && Number(match[10]) <= 59)
  return (
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= daysInMonth &&
    hour <= 23 &&
    minute <= 59 &&
    second <= 59 &&
    offsetOk
  )
}

const isoTime = z.string().refine(isTimestamp)
const object = z.record(z.string(), z.unknown())

/** One event as an SDK sends it. Unknown top-level fields are ignored, not rejected. */
export const eventSchema = z.object({
  /** Made once by the SDK and kept across retries: deduplication relies on it. */
  event_id: z.guid(),
  /** `snake_case`, object then past-tense verb. Names starting with `$` are the SDKs' own. */
  event: z.string().trim().min(1).max(EVENT_LIMITS.nameLength),
  user_id: id.nullish(),
  anonymous_id: id.nullish(),
  /** When it happened. A time zone or `Z` is required. */
  timestamp: isoTime,
  /** When the SDK sent it, to correct the client's clock. */
  sent_at: isoTime.nullish(),
  properties: object.nullish(),
  /** Set by the SDK: platform, library and its version. May grow. */
  context: object.nullish(),
})
export type TrackedEvent = z.infer<typeof eventSchema>

/** What `POST /v1/events` takes: a batch, or a single event on its own. */
export interface EventBatch {
  events: TrackedEvent[]
  /** For `navigator.sendBeacon`, which cannot send an `Authorization` header. */
  api_key?: string
}

export interface Rejection {
  /** Where the event was in the batch. */
  index: number
  event_id?: string
  code: RejectionCode
  message: string
}

/** The body of a `202`: every event was either accepted or is listed here. */
export interface IngestResponse {
  /** Accepted events, including ones already received before. */
  accepted: number
  rejected: Rejection[]
}

/** Bytes in UTF-8, without depending on the DOM's or Node's encoder. */
function utf8Length(text: string): number {
  let bytes = 0
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4
  }
  return bytes
}

/** Nesting depth of a JSON value: a scalar is 0, an object or array is 1 + its deepest child. */
function depth(value: unknown): number {
  if (value === null || typeof value !== 'object') return 0
  let deepest = 0
  for (const child of Object.values(value)) deepest = Math.max(deepest, depth(child))
  return 1 + deepest
}

const FIELD_CODES: Partial<Record<string, RejectionCode>> = {
  event_id: 'invalid_event_id',
  event: 'invalid_event',
  user_id: 'invalid_user_id',
  anonymous_id: 'invalid_anonymous_id',
  timestamp: 'invalid_timestamp',
  sent_at: 'invalid_sent_at',
  properties: 'invalid_properties',
  context: 'invalid_context',
}

export type Validation =
  | { ok: true; event: TrackedEvent }
  | { ok: false; code: RejectionCode; message: string }

/**
 * The ingestion rules, in TypeScript. `receivedAt` is when the server got the batch.
 * Checks run in a fixed order, so every implementation reports the same first problem.
 */
export function validateEvent(input: unknown, receivedAt: Date): Validation {
  const fail = (code: RejectionCode, message: string): Validation => ({ ok: false, code, message })
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return fail('not_an_object', 'An event must be a JSON object')
  }
  if (utf8Length(JSON.stringify(input)) > EVENT_LIMITS.eventBytes) {
    return fail('event_too_large', `An event may be at most ${EVENT_LIMITS.eventBytes} bytes`)
  }
  const parsed = eventSchema.safeParse(input)
  if (!parsed.success) {
    // Report the first field in schema order, as the Go service does.
    const fields = new Set(parsed.error.issues.map((issue) => String(issue.path[0])))
    const field = Object.keys(FIELD_CODES).find((name) => fields.has(name)) ?? 'event'
    return fail(FIELD_CODES[field] ?? 'invalid_event', `\`${field}\` is missing or invalid`)
  }
  const event = parsed.data
  if (!event.user_id && !event.anonymous_id) {
    return fail('missing_identity', 'Set `user_id`, `anonymous_id` or both')
  }
  if (event.properties) {
    if (Object.keys(event.properties).length > EVENT_LIMITS.properties) {
      return fail('too_many_properties', `At most ${EVENT_LIMITS.properties} properties`)
    }
    if (depth(event.properties) > EVENT_LIMITS.depth) {
      return fail('properties_too_deep', `Properties may nest ${EVENT_LIMITS.depth} levels deep`)
    }
  }
  const time = correctedTimestamp(event, receivedAt).getTime()
  if (
    time < receivedAt.getTime() - EVENT_LIMITS.maxAgeMs ||
    time > receivedAt.getTime() + EVENT_LIMITS.maxFutureMs
  ) {
    return fail('timestamp_out_of_range', 'The timestamp is too far in the past or future')
  }
  return { ok: true, event }
}

/**
 * When the event happened, by the server's clock. A client whose clock is off
 * sends `sent_at` off by the same amount, so the difference to `receivedAt` corrects both.
 */
export function correctedTimestamp(event: TrackedEvent, receivedAt: Date): Date {
  const timestamp = new Date(event.timestamp).getTime()
  if (!event.sent_at) return new Date(timestamp)
  return new Date(timestamp + receivedAt.getTime() - new Date(event.sent_at).getTime())
}
