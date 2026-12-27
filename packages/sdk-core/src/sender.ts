import type { EventBatch, IngestResponse, TrackedEvent } from '@dataplot/protocol'
import { byteLength, EVENT_OVERHEAD_BYTES, LIMITS, type QueuedEvent } from './event.ts'
import { DEFAULT_CONFIG, type SenderOptions, withOptions } from './options.ts'
import { backoff, retryAfter, startTimer, type Timer } from './retry.ts'
import type { SafeStorage } from './storage.ts'

const EVENTS_PATH = '/v1/events'
const QUEUE_KEY = 'dataplot:queue'
/** How long to wait after a `402`, unless the server says. */
const PAUSE_MS = 5 * 60_000
/** Browsers refuse beacons over 64 KiB, counting everything queued by the page. */
const BEACON_BYTES = 60 * 1024
/** What a request holds besides its events. */
const BODY_OVERHEAD_BYTES = 32

/** What to do after sending a batch. */
type Outcome =
  | { next: 'continue' }
  | { next: 'retry'; delay?: number | undefined }
  | { next: 'pause'; delay: number }
  | { next: 'stop' }

/** Holds events and gets them to the ingestion service: batches, retries and pauses. */
export class Sender {
  #config = DEFAULT_CONFIG
  /** Where unsent events are kept. Undefined until it may be used. */
  #storage: SafeStorage | undefined
  #queue: QueuedEvent[] = []
  /** Sends run one after another, so a batch is never sent twice at once. */
  #sending: Promise<void> = Promise.resolve()
  #flushTimer: Timer | undefined
  #retryTimer: Timer | undefined
  /** Failed attempts in a row. */
  #failures = 0
  /** The key is wrong, so nothing is sent until `configure` gives another. */
  #isRefused = false
  #pausedUntil = 0
  #isClosed = false

  constructor(options: SenderOptions) {
    this.configure(options)
    if (!this.isReady) {
      console.warn('[dataplot] initialize needs an apiKey and a host: nothing will be sent')
    }
  }

  /** Whether the key was refused. */
  get isRefused(): boolean {
    return this.#isRefused
  }

  /** Whether there is a key and a host. */
  get isReady(): boolean {
    return this.#config.apiKey !== '' && this.#config.host !== ''
  }

  get maxQueueSize(): number {
    return this.#config.maxQueueSize
  }

  configure(options: Partial<SenderOptions>): void {
    const { apiKey } = this.#config
    this.#config = withOptions(this.#config, options)
    if (this.#config.apiKey !== apiKey) this.#isRefused = false
  }

  log = (...args: unknown[]): void => {
    if (this.#config.debug) console.debug('[dataplot]', ...args)
  }

  // The queue

  /** From now on unsent events survive a restart. Takes over those of the last run. */
  open(storage: SafeStorage): void {
    this.#storage = storage
    const kept = storage.read<QueuedEvent[]>(QUEUE_KEY)
    if (Array.isArray(kept)) this.#queue = [...kept, ...this.#queue].slice(-this.maxQueueSize)
    if (this.#queue.length > 0) this.#scheduleFlush()
  }

  add(event: QueuedEvent): void {
    this.#queue.push(event)
    const overflow = this.#queue.length - this.maxQueueSize
    if (overflow > 0) {
      this.#queue.splice(0, overflow)
      this.log(`dropped the ${overflow} oldest unsent events: the queue is full`)
    }
    this.#store()
    this.log(`queued ${event.event}`, event)
    if (this.#queue.length >= this.#config.flushAt && !this.#retryTimer) void this.flush()
    else this.#scheduleFlush()
  }

  /** Forgets everything not yet sent, here and in storage. */
  clear(): void {
    this.#queue = []
    this.#storage?.remove(QUEUE_KEY)
    this.#storage = undefined
    this.#clearTimers()
  }

  #remove(batch: QueuedEvent[]): void {
    const ids = new Set(batch.map((event) => event.event_id))
    this.#queue = this.#queue.filter((event) => !ids.has(event.event_id))
    this.#store()
  }

  #store(): void {
    if (this.#queue.length === 0) this.#storage?.remove(QUEUE_KEY)
    else this.#storage?.write(QUEUE_KEY, this.#queue)
  }

  /** The oldest events that fit in one request. */
  #nextBatch(maxBytes: number): QueuedEvent[] {
    const batch: QueuedEvent[] = []
    let bytes = BODY_OVERHEAD_BYTES
    for (const event of this.#queue) {
      if (batch.length >= LIMITS.batchEvents) break
      bytes += byteLength(JSON.stringify(event)) + EVENT_OVERHEAD_BYTES
      if (batch.length > 0 && bytes > maxBytes) break
      batch.push(event)
    }
    return batch
  }

  // Sending

  /** Sends every waiting event now. Resolves when done; never rejects. */
  flush(): Promise<void> {
    this.#sending = this.#sending.then(() => this.#sendQueue()).catch(this.log)
    return this.#sending
  }

  /** Sends what is left, and no more after that. */
  async close(): Promise<void> {
    this.#isClosed = true
    await this.flush()
    this.#clearTimers()
  }

  /** `GET` a path of the ingestion service. */
  get(path: string): Promise<Response> {
    return this.#request(path, { method: 'GET' })
  }

  /** The key was refused. Nothing is sent until there is another. */
  refuse(): void {
    this.#isRefused = true
    console.warn('[dataplot] the API key was refused (401): stopped sending')
  }

  /** Sends what is left as a page closes, and leaves in storage what does not fit. */
  beacon(): void {
    if (typeof navigator === 'undefined' || typeof navigator.sendBeacon !== 'function') return
    while (this.#queue.length > 0 && this.#canSend()) {
      const batch = this.#nextBatch(BEACON_BYTES)
      // A beacon cannot set headers. So the key goes in the body, and as text/plain it needs no
      // CORS preflight, which a beacon cannot do either.
      const body: EventBatch = { events: stamped(batch), api_key: this.#config.apiKey }
      const blob = new Blob([JSON.stringify(body)], { type: 'text/plain' })
      if (!navigator.sendBeacon(this.#config.host + EVENTS_PATH, blob)) return
      this.#remove(batch)
      this.log(`sent ${batch.length} events with a beacon`)
    }
  }

  #canSend(): boolean {
    return this.isReady && !this.#isRefused && this.#pauseLeft() <= 0
  }

  #pauseLeft(): number {
    return this.#pausedUntil - Date.now()
  }

  async #sendQueue(): Promise<void> {
    this.#clearTimers()
    while (this.#queue.length > 0 && this.#canSend()) {
      const outcome = await this.#deliver(this.#nextBatch(LIMITS.bodyBytes))
      switch (outcome.next) {
        case 'continue':
          this.#failures = 0
          break
        case 'retry':
          this.#failures += 1
          this.#scheduleRetry(outcome.delay ?? backoff(this.#failures))
          return
        case 'pause':
          this.#pausedUntil = Date.now() + outcome.delay
          break
        case 'stop':
          return
      }
    }
    // Flushing early does not end a pause: wake up when it does.
    if (this.#queue.length > 0 && this.#pauseLeft() > 0) this.#scheduleRetry(this.#pauseLeft())
  }

  /** Sends one batch, and removes from the queue whatever must not be sent again. */
  async #deliver(batch: QueuedEvent[]): Promise<Outcome> {
    let response: Response
    try {
      response = await this.#post(batch)
    } catch (error) {
      this.log(`could not reach ${this.#config.host}, will retry`, error)
      return { next: 'retry' }
    }
    const { status } = response
    if (response.ok) {
      this.#remove(batch)
      await this.#logSent(response, batch)
      return { next: 'continue' }
    }
    if (status === 401) {
      this.refuse()
      return { next: 'stop' }
    }
    if (status === 402) {
      this.#remove(batch)
      this.log(`dropped ${batch.length} events: the allowance is used up (402), pausing`)
      return { next: 'pause', delay: retryAfter(response) ?? PAUSE_MS }
    }
    if (status === 413 && batch.length > 1) return this.#deliverHalves(batch)
    if (status === 408 || status === 429 || status >= 500) {
      this.log(`the server answered ${status}, will retry`)
      return { next: 'retry', delay: status === 429 ? retryAfter(response) : undefined }
    }
    // Any other client error: sending the same request again cannot help.
    this.#remove(batch)
    const reason = await response.text().catch(() => '')
    this.log(`dropped ${batch.length} events: the server answered ${status}`, reason)
    return { next: 'continue' }
  }

  async #deliverHalves(batch: QueuedEvent[]): Promise<Outcome> {
    this.log(`batch too large (413): splitting ${batch.length} events in two`)
    const middle = Math.ceil(batch.length / 2)
    const first = await this.#deliver(batch.slice(0, middle))
    return first.next === 'continue' ? this.#deliver(batch.slice(middle)) : first
  }

  #post(batch: QueuedEvent[]): Promise<Response> {
    const body: EventBatch = { events: stamped(batch) }
    return this.#request(EVENTS_PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  }

  async #request(path: string, init: RequestInit): Promise<Response> {
    const { fetch = globalThis.fetch, host, apiKey, timeout } = this.#config
    // Not `AbortSignal.timeout`: React Native and older Safari do not have it.
    const controller = new AbortController()
    const timer = startTimer(() => controller.abort(), timeout)
    try {
      return await fetch(host + path, {
        ...init,
        headers: { ...init.headers, Authorization: `Bearer ${apiKey}` },
        signal: controller.signal,
      })
    } finally {
      clearTimeout(timer)
    }
  }

  /** The server may accept a batch and still reject some of its events. */
  async #logSent(response: Response, batch: QueuedEvent[]): Promise<void> {
    if (!this.#config.debug) return
    this.log(`sent ${batch.length} events`)
    const answer = (await response.json().catch(() => undefined)) as IngestResponse | undefined
    if (!Array.isArray(answer?.rejected)) return
    for (const { index, code, message } of answer.rejected) {
      this.log(`rejected ${batch[index]?.event ?? '?'}: ${code}, ${message}`)
    }
  }

  // Timers

  #scheduleFlush(): void {
    if (this.#flushTimer || this.#retryTimer || this.#isClosed) return
    this.#flushTimer = startTimer(() => void this.flush(), this.#config.flushInterval)
  }

  #scheduleRetry(delay: number): void {
    this.#clearTimers()
    if (this.#isClosed) return
    this.log(`next attempt in ${delay} ms`)
    this.#retryTimer = startTimer(() => void this.flush(), delay)
  }

  #clearTimers(): void {
    clearTimeout(this.#flushTimer)
    clearTimeout(this.#retryTimer)
    this.#flushTimer = undefined
    this.#retryTimer = undefined
  }
}

/** With when they are sent, so the server can correct the clock of this device. */
function stamped(batch: QueuedEvent[]): TrackedEvent[] {
  const sentAt = new Date().toISOString()
  return batch.map((event) => ({ ...event, sent_at: sentAt }))
}
