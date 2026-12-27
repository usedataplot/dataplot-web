import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DataplotClient } from './client.ts'
import type { ClientOptions } from './options.ts'
import type { Platform } from './platform.ts'
import { type KeyValueStorage, memoryStorage } from './storage.ts'
import { accepted, fakeServer } from './test/server.ts'

const HOST = 'http://ingest.test'

const status = (code: number, headers?: Record<string, string>) => () =>
  new Response(null, { status: code, ...(headers ? { headers } : {}) })

/** A device that knows a lot, to see what is kept of it. */
const FACTS = { language: 'da', page_path: '/', page_url: 'http://x.test/?q=1', cpu_cores: 8 }

function setup(
  server: ReturnType<typeof fakeServer>,
  {
    storage = memoryStorage(),
    device = {},
    ...options
  }: Partial<ClientOptions> & { storage?: KeyValueStorage; device?: Partial<Platform> } = {},
) {
  return new DataplotClient(
    { apiKey: 'dp_test', host: HOST, fetch: server.fetch, ...options },
    {
      library: 'test',
      version: '1.0.0',
      name: 'web',
      storage,
      facts: () => ({}),
      ...device,
    },
  )
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('sending', () => {
  it('posts a batch to /v1/events with the key as a bearer token', async () => {
    const server = fakeServer()
    const client = setup(server, { host: 'http://localhost:4200/' })
    client.track('page_viewed', { path: '/' })
    await client.flush()

    const [request] = server.requests
    expect(request?.url).toBe('http://localhost:4200/v1/events')
    expect(request?.headers).toMatchObject({
      Authorization: 'Bearer dp_test',
      'Content-Type': 'application/json',
    })
    expect(request?.body.api_key).toBeUndefined()
    expect(request?.body.events[0]?.context).toEqual({
      library: 'test',
      library_version: '1.0.0',
      platform: 'web',
      session_id: expect.any(String),
    })
  })

  it('sends nothing, and says so, without a host', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const server = fakeServer()
    const client = setup(server, { host: '' })
    client.track('page_viewed')
    await client.flush()
    expect(server.requests).toHaveLength(0)
    expect(warn).toHaveBeenCalledOnce()
  })

  it('collects nothing it was not given', async () => {
    const server = fakeServer()
    const client = setup(server)
    client.track('page_viewed')
    await client.flush()
    expect(Object.keys(server.events()[0] ?? {}).sort()).toEqual(
      ['anonymous_id', 'context', 'event', 'event_id', 'sent_at', 'timestamp'].sort(),
    )
  })
})

describe('batching', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  it('sends once flushAt events are waiting', async () => {
    const server = fakeServer()
    const client = setup(server, { flushAt: 3 })
    client.track('a')
    client.track('b')
    await vi.advanceTimersByTimeAsync(0)
    expect(server.requests).toHaveLength(0)
    client.track('c')
    await vi.advanceTimersByTimeAsync(0)
    expect(server.requests).toHaveLength(1)
    expect(server.requests[0]?.body.events).toHaveLength(3)
  })

  it('sends after flushInterval', async () => {
    const server = fakeServer()
    const client = setup(server)
    client.track('a')
    await vi.advanceTimersByTimeAsync(4999)
    expect(server.requests).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(server.requests).toHaveLength(1)
  })

  it('puts at most 500 events in one request', async () => {
    const server = fakeServer()
    const client = setup(server, { flushAt: 500, maxQueueSize: 2000 })
    for (let i = 0; i < 1100; i++) client.track('a')
    await client.flush()
    expect(server.requests.map((request) => request.body.events.length)).toEqual([500, 500, 100])
  })
})

describe('retries', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0)
  })

  it('backs off exponentially on 5xx and keeps the event IDs', async () => {
    const server = fakeServer((body, attempt) => (attempt <= 3 ? status(503)() : accepted(body, 0)))
    const client = setup(server)
    client.track('a')
    await client.flush()
    expect(server.requests).toHaveLength(1)

    // With no jitter, the waits are half of 1 s, 2 s and 4 s.
    for (const [wait, count] of [
      [499, 1],
      [1, 2],
      [999, 2],
      [1, 3],
      [2000, 4],
    ] as const) {
      await vi.advanceTimersByTimeAsync(wait)
      expect(server.requests).toHaveLength(count)
    }
    const ids = server.requests.map((request) => request.body.events[0]?.event_id)
    expect(new Set(ids).size).toBe(1)
    const sentAt = server.requests.map((request) => request.body.events[0]?.sent_at)
    expect(new Set(sentAt).size).toBe(4)

    await vi.advanceTimersByTimeAsync(60_000)
    expect(server.requests).toHaveLength(4)
  })

  it('adds jitter', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(1)
    const server = fakeServer(status(500))
    const client = setup(server)
    client.track('a')
    await client.flush()
    await vi.advanceTimersByTimeAsync(999)
    expect(server.requests).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(server.requests).toHaveLength(2)
  })

  it('retries when the API cannot be reached', async () => {
    let up = false
    const server = fakeServer((body) => {
      if (!up) throw new TypeError('fetch failed')
      return accepted(body, 0)
    })
    const client = setup(server)
    client.track('a')
    await expect(client.flush()).resolves.toBeUndefined()
    up = true
    await vi.advanceTimersByTimeAsync(500)
    expect(server.requests).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(server.requests).toHaveLength(2)
  })

  it('honours Retry-After on 429', async () => {
    const server = fakeServer((body, attempt) =>
      attempt === 1 ? status(429, { 'Retry-After': '7' })() : accepted(body, 0),
    )
    const client = setup(server)
    client.track('a')
    await client.flush()
    await vi.advanceTimersByTimeAsync(6999)
    expect(server.requests).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(server.requests).toHaveLength(2)
  })

  it('splits a batch the server finds too large (413)', async () => {
    const server = fakeServer((body) =>
      body.events.length > 2 ? status(413)() : accepted(body, 0),
    )
    const client = setup(server)
    for (const name of ['a', 'b', 'c', 'd', 'e']) client.track(name)
    await client.flush()
    const delivered = server.requests
      .filter((request) => request.body.events.length <= 2)
      .flatMap((request) => request.body.events.map((event) => event.event))
    expect(delivered).toEqual(['a', 'b', 'c', 'd', 'e'])
    await client.flush()
    expect(server.requests.length).toBe(5) // 5, then 3 and 2, then 2 and 1
  })

  it('drops a single event that is still too large (413)', async () => {
    const server = fakeServer(status(413))
    const client = setup(server)
    client.track('a')
    await client.flush()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(server.requests).toHaveLength(1)
  })

  it('stops sending after 401 until the key changes', async () => {
    const server = fakeServer((body, attempt) =>
      attempt === 1 ? status(401)() : accepted(body, 0),
    )
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const client = setup(server)
    client.track('a')
    await client.flush()
    client.track('b')
    await client.flush()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(server.requests).toHaveLength(1)
    expect(warn).toHaveBeenCalled()

    client.configure({ apiKey: 'dp_new' })
    await client.flush()
    expect(server.requests).toHaveLength(2)
    expect(server.requests[1]?.headers.Authorization).toBe('Bearer dp_new')
    expect(server.requests[1]?.body.events.map((event) => event.event)).toEqual(['a', 'b'])
  })

  it('drops the batch and pauses after 402', async () => {
    const server = fakeServer((body, attempt) =>
      attempt === 1 ? status(402)() : accepted(body, 0),
    )
    const client = setup(server)
    client.track('a')
    await client.flush()
    client.track('b')
    await client.flush()
    expect(server.requests).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(server.requests).toHaveLength(2)
    expect(server.requests[1]?.body.events.map((event) => event.event)).toEqual(['b'])
  })

  it('drops a malformed batch (400) without retrying', async () => {
    const server = fakeServer(status(400))
    const client = setup(server)
    client.track('a')
    await client.flush()
    await client.flush()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(server.requests).toHaveLength(1)
  })

  it('logs rejected events in debug mode (202)', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {})
    const server = fakeServer(() =>
      Response.json(
        { accepted: 0, rejected: [{ index: 0, code: 'invalid_event', message: 'no' }] },
        { status: 202 },
      ),
    )
    const client = setup(server, { debug: true })
    client.track('a')
    await client.flush()
    await client.flush()
    expect(server.requests).toHaveLength(1)
    expect(debug.mock.calls.flat().join(' ')).toContain('invalid_event')
  })
})

describe('storage', () => {
  it('keeps unsent events and sends them from the next client', async () => {
    const storage = memoryStorage()
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const offline = fakeServer(() => {
      throw new TypeError('offline')
    })
    const first = setup(offline, { storage })
    first.track('a')
    first.track('b')
    await first.flush()
    await first.shutdown()

    const server = fakeServer()
    const second = setup(server, { storage })
    await second.flush()
    expect(server.events().map((event) => event.event)).toEqual(['a', 'b'])
    expect(server.events().map((event) => event.event_id)).toEqual(
      offline.requests[0]?.body.events.map((event) => event.event_id),
    )
  })

  it('keeps at most maxQueueSize events, dropping the oldest', async () => {
    const server = fakeServer()
    const client = setup(server, { maxQueueSize: 3, flushAt: 100 })
    for (const name of ['a', 'b', 'c', 'd', 'e']) client.track(name)
    await client.flush()
    expect(server.events().map((event) => event.event)).toEqual(['c', 'd', 'e'])
  })

  it('keeps the anonymous ID until reset', async () => {
    const storage = memoryStorage()
    const server = fakeServer()
    setup(server, { storage }).track('a')
    const client = setup(server, { storage })
    client.track('b')
    client.reset()
    client.track('c')
    await client.flush()
    const [a, b, c] = server.events().map((event) => event.anonymous_id)
    expect(a).toBe(b)
    expect(c).not.toBe(a)
  })

  it('starts a new anonymous ID when a different user signs in', async () => {
    const server = fakeServer()
    const client = setup(server)
    client.identify('user_1')
    client.identify('user_1')
    client.identify('user_2')
    await client.flush()
    const [one, again, two] = server.events().map((event) => event.anonymous_id)
    expect(again).toBe(one)
    expect(two).not.toBe(one)
  })

  it('remembers opting out', async () => {
    const storage = memoryStorage()
    const server = fakeServer()
    setup(server, { storage }).optOut()
    const client = setup(server, { storage })
    expect(client.hasOptedOut()).toBe(true)
    client.track('a')
    await client.flush()
    expect(server.requests).toHaveLength(0)
  })

  it('drops waiting events on opt-out', async () => {
    const server = fakeServer()
    const client = setup(server, { flushAt: 100 })
    client.track('a')
    client.optOut()
    client.optIn()
    await client.flush()
    expect(server.requests).toHaveLength(0)
  })
})

describe('never throws', () => {
  it('survives a fetch that throws synchronously', async () => {
    const client = setup(fakeServer(), {
      fetch: () => {
        throw new Error('boom')
      },
    })
    client.track('a')
    await expect(client.flush()).resolves.toBeUndefined()
    await expect(client.shutdown()).resolves.toBeUndefined()
  })

  it('survives storage that throws', async () => {
    const broken: KeyValueStorage = {
      getItem: () => {
        throw new Error('denied')
      },
      setItem: () => {
        throw new Error('quota')
      },
      removeItem: () => {
        throw new Error('denied')
      },
    }
    const server = fakeServer()
    const client = setup(server, { storage: broken })
    client.track('a')
    client.identify('user_1')
    client.reset()
    client.optOut()
    client.optIn()
    client.track('b')
    await client.flush()
    // Opting out dropped `a` and `$identify`: only `b` is left.
    expect(server.events().map((event) => event.event)).toEqual(['b'])
  })

  it('survives bad input', async () => {
    const server = fakeServer()
    const client = setup(server)
    const circular: Record<string, unknown> = {}
    circular.self = circular
    expect(() => {
      client.track('circular', circular)
      client.track('bigint', { n: 1n })
      client.track(undefined as unknown as string)
      client.track('')
      client.track('x'.repeat(201))
      client.track('array', [1] as unknown as Record<string, unknown>)
      client.identify(42 as unknown as string)
      client.group(null as unknown as string)
      client.configure({ flushAt: Number.NaN, host: 5 as unknown as string })
      client.track('huge', { text: 'x'.repeat(40_000) })
    }).not.toThrow()
    await client.flush()
    expect(server.events().map((event) => event.event)).toEqual(['array'])
    expect(server.events()[0]?.properties).toBeUndefined()
  })

  it('works without an API key, sending nothing', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const server = fakeServer()
    const client = setup(server, { apiKey: '' })
    client.track('a')
    await client.flush()
    expect(server.requests).toHaveLength(0)
  })
})

describe('shutdown', () => {
  it('sends what is left', async () => {
    const server = fakeServer()
    const client = setup(server, { flushAt: 100 })
    client.track('a')
    await client.shutdown()
    expect(server.events()).toHaveLength(1)
    client.track('b')
    await client.flush()
    expect(server.events()).toHaveLength(1)
  })
})

describe('the data policy', () => {
  const facts = () => FACTS
  const context = (server: ReturnType<typeof fakeServer>) => server.events()[0]?.context

  it('sends what the project allows, and nothing before it knows', async () => {
    const storage = memoryStorage()
    const setItem = vi.spyOn(storage, 'setItem')
    const server = fakeServer(accepted, { locale: false })
    const client = setup(server, { storage, device: { facts } })
    client.track('a')
    expect(client.consent()).toBe('unknown')
    expect(setItem).not.toHaveBeenCalled()
    await client.flush()
    expect(server.asked()).toBe(1)
    expect(client.consent()).toBe('not_needed')
    expect(context(server)).toMatchObject({ page_path: '/' })
    for (const field of ['language', 'page_url', 'cpu_cores']) {
      expect(context(server)).not.toHaveProperty(field)
    }
  })

  it('lets code make it stricter, never looser', async () => {
    const server = fakeServer()
    const client = setup(server, {
      device: { facts },
      policy: { page: 'none', technical: true, blocked: ['email'] },
    })
    client.track('a', { email: 'ada@example.com', plan: 'pro' })
    await client.flush()
    expect(context(server)).toMatchObject({ language: 'da' })
    expect(context(server)).not.toHaveProperty('page_path')
    expect(context(server)).not.toHaveProperty('cpu_cores')
    expect(server.events()[0]?.properties).toEqual({ plan: 'pro' })
  })

  it('leaves out a campaign it kept from before the project turned that off', async () => {
    const storage = memoryStorage()
    const device = { facts: () => ({ utm_source: 'newsletter' }) }
    const before = setup(fakeServer(), { storage, device })
    before.track('a')
    await before.shutdown()
    const server = fakeServer(accepted, { campaign: false })
    const client = setup(server, { storage })
    client.track('b')
    await client.flush()
    expect(context(server)).toHaveProperty('session_id')
    expect(context(server)).not.toHaveProperty('utm_source')
  })

  it('takes a misspelled policy for the strictest', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const client = setup(fakeServer(), { policy: 'gdpr' as 'eu', remotePolicy: false })
    expect(client.consent()).toBe('needed')
  })

  it('can do without asking', async () => {
    const server = fakeServer()
    const client = setup(server, { remotePolicy: false })
    client.track('a')
    await client.flush()
    expect(server.asked()).toBe(0)
    expect(server.events()).toHaveLength(1)
  })

  it('uses the default with a server from before policies', async () => {
    const server = fakeServer(accepted, status(404))
    const client = setup(server, { device: { facts } })
    client.track('a')
    await client.flush()
    expect(context(server)).toMatchObject({ language: 'da' })
  })

  it('holds everything while there is no answer, and asks again', async () => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0)
    let up = false
    const server = fakeServer(accepted, () => {
      if (!up) throw new TypeError('offline')
      return Response.json({ policy: { consent: false } })
    })
    const client = setup(server)
    const before = new Date().toISOString()
    client.track('a')
    await client.flush()
    expect(server.requests).toHaveLength(0)
    up = true
    await vi.advanceTimersByTimeAsync(20_000)
    expect(server.events()).toHaveLength(1)
    // When it happened, not when it could be sent.
    expect(server.events()[0]?.timestamp).toBe(before)
  })
})

describe('consent', () => {
  it('stores and sends nothing until the person agrees, then what waited', async () => {
    const storage = memoryStorage()
    const setItem = vi.spyOn(storage, 'setItem')
    const server = fakeServer(accepted, { consent: true })
    const onConsentNeeded = vi.fn()
    const client = setup(server, { storage, onConsentNeeded })
    client.track('a')
    client.identify('user_1')
    await client.flush()
    expect(client.consent()).toBe('needed')
    expect(onConsentNeeded).toHaveBeenCalledOnce()
    expect(setItem).not.toHaveBeenCalled()
    expect(server.requests).toHaveLength(0)

    client.grantConsent()
    await client.flush()
    expect(client.consent()).toBe('granted')
    expect(server.events().map((event) => event.event)).toEqual(['a', '$identify'])

    // The next visit does not ask again.
    const next = setup(server, { storage, onConsentNeeded })
    next.track('b')
    await next.flush()
    expect(onConsentNeeded).toHaveBeenCalledOnce()
    expect(server.events()[2]?.anonymous_id).toBe(server.events()[0]?.anonymous_id)
  })

  it('leaves nothing but the answer on the device after a no', async () => {
    const kept = new Map<string, string>()
    const storage: KeyValueStorage = {
      getItem: (key) => kept.get(key) ?? null,
      setItem: (key, value) => void kept.set(key, value),
      removeItem: (key) => void kept.delete(key),
    }
    const server = fakeServer()
    const client = setup(server, { storage, flushAt: 100 })
    client.track('a')
    await client.flush()
    client.track('b')
    client.denyConsent()
    client.track('c')
    await client.flush()
    expect(server.events().map((event) => event.event)).toEqual(['a'])
    expect([...kept]).toEqual([['dataplot:consent', '"denied"']])
  })

  it('asks a browser that sends Global Privacy Control, if the policy says so', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const gpc = () => true
    const careful = setup(fakeServer(), { device: { gpc } })
    await careful.flush()
    expect(careful.consent()).toBe('needed')
    const other = setup(fakeServer(accepted, { gpc: false }), { device: { gpc } })
    await other.flush()
    expect(other.consent()).toBe('not_needed')
  })
})

describe('events with a name for people', () => {
  it('makes the ID from the name, unless it has one', async () => {
    const server = fakeServer()
    const client = setup(server)
    client.track({ name: 'Checkout completed!', description: 'Paid', properties: { total: 49 } })
    client.track({ id: 'paid', name: 'Checkout completed' }, { total: 50 })
    client.track({ name: 'Købt på ny' })
    client.track({ name: '  ' })
    client.track({} as { id: string })
    await client.flush()
    expect(server.events()).toMatchObject([
      {
        event: 'checkout_completed',
        properties: { total: 49 },
        context: { event_name: 'Checkout completed!', event_description: 'Paid' },
      },
      { event: 'paid', properties: { total: 50 }, context: { event_name: 'Checkout completed' } },
      { event: 'købt_på_ny' },
    ])
    expect(server.events()).toHaveLength(3)
  })
})

describe('visits', () => {
  it('share an ID and a campaign until half an hour of silence', async () => {
    vi.useFakeTimers()
    const server = fakeServer()
    let facts: Record<string, unknown> = { utm_source: 'newsletter' }
    const client = setup(server, { flushInterval: 0, device: { facts: () => facts } })
    client.track('a')
    facts = {}
    await vi.advanceTimersByTimeAsync(29 * 60_000)
    client.track('b')
    await vi.advanceTimersByTimeAsync(31 * 60_000)
    client.track('c')
    await vi.advanceTimersByTimeAsync(10)
    const [a, b, c] = server.events().map((event) => event.context)
    expect(b).toEqual(a)
    expect(a?.utm_source).toBe('newsletter')
    expect(c?.session_id).not.toBe(a?.session_id)
    expect(c?.utm_source).toBeUndefined()
  })
})
