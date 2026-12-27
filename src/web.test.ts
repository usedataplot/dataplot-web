import type { EventBatch } from '@dataplot/protocol'
import { memoryStorage } from '@dataplot/sdk-core'
import { describeConformance, fakeServer } from '@dataplot/sdk-core/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import pkg from '../package.json' with { type: 'json' }
import { createClient, type DataplotOptions, VERSION } from './index.ts'

const HOST = 'http://ingest.test'

beforeEach(() => void vi.spyOn(console, 'warn').mockImplementation(() => {}))
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('in a page', () => {
  beforeEach(() => {
    const page = Object.assign(new EventTarget(), { location: new URL('https://shop.test/') })
    vi.stubGlobal('window', page)
    vi.stubGlobal('document', Object.assign(new EventTarget(), { title: '', referrer: '' }))
  })
  describeConformance(
    { library: 'dataplot-web', version: VERSION, publishedVersion: pkg.version },
    (options) => createClient({ ...options, storage: 'memory' }),
  )
})

describe('in a browser', () => {
  function browser() {
    const page = new EventTarget()
    const document = Object.assign(new EventTarget(), { visibilityState: 'visible' })
    const localStorage = memoryStorage()
    const beacons: { url: string; body: Blob }[] = []
    const location = new URL(
      'https://shop.test/pricing?utm_source=newsletter&email=ada@example.com',
    )
    const history = { pushState: move, replaceState: move }
    function move(_: unknown, __: string, url?: string | URL | null) {
      location.href = new URL(String(url), location).href
    }
    const navigator = {
      sendBeacon: (url: string, body: Blob) => beacons.push({ url, body }) > 0,
      language: 'da-DK',
      hardwareConcurrency: 8,
      userAgent: 'Mozilla/5.0 (Macintosh)',
      maxTouchPoints: 5,
    }
    Object.assign(page, { location, history, navigator, innerWidth: 390, innerHeight: 844 })
    Object.assign(document, { title: 'Prices', referrer: 'https://search.test/?q=prices' })
    vi.stubGlobal('window', page)
    vi.stubGlobal('document', document)
    vi.stubGlobal('localStorage', localStorage)
    vi.stubGlobal('navigator', navigator)
    const hide = () => {
      document.visibilityState = 'hidden'
      document.dispatchEvent(new Event('visibilitychange'))
    }
    return { page, history, localStorage, beacons, hide }
  }

  it('says it is on the web and keeps state in localStorage', async () => {
    const { localStorage } = browser()
    const server = fakeServer()
    const client = createClient({
      apiKey: 'dp_test',
      host: HOST,
      fetch: server.fetch,
      remotePolicy: false,
      flushAt: 100,
    })
    client.track('a')
    expect(localStorage.getItem('dataplot:queue')).toContain('"a"')
    await client.flush()
    expect(server.events()[0]?.context?.platform).toBe('web')
    expect(localStorage.getItem('dataplot:queue')).toBeNull()
    expect(localStorage.getItem('dataplot:identity')).toContain(server.events()[0]?.anonymous_id)
  })

  it('sends what is left with a beacon when the page is hidden', async () => {
    const { beacons, hide, localStorage } = browser()
    const server = fakeServer()
    const client = createClient({
      apiKey: 'dp_test',
      host: HOST,
      fetch: server.fetch,
      remotePolicy: false,
      flushAt: 100,
    })
    client.track('a')
    client.track('b')
    hide()

    expect(server.requests).toHaveLength(0)
    expect(beacons).toHaveLength(1)
    expect(beacons[0]?.url).toBe(`${HOST}/v1/events`)
    expect(beacons[0]?.body.type).toBe('text/plain')
    const body = JSON.parse((await beacons[0]?.body.text()) ?? '{}') as EventBatch
    expect(body.api_key).toBe('dp_test')
    expect(body.events.map((event) => event.event)).toEqual(['a', 'b'])
    expect(body.events[0]?.sent_at).toBeTypeOf('string')
    expect(localStorage.getItem('dataplot:queue')).toBeNull()
  })

  it('keeps events when the beacon is refused', () => {
    const { page, localStorage } = browser()
    vi.stubGlobal('navigator', { sendBeacon: () => false })
    const client = createClient({
      apiKey: 'dp_test',
      host: HOST,
      fetch: fakeServer().fetch,
      remotePolicy: false,
      flushAt: 100,
    })
    client.track('a')
    page.dispatchEvent(new Event('pagehide'))
    expect(localStorage.getItem('dataplot:queue')).toContain('"a"')
  })

  it('stops listening after shutdown', async () => {
    const { beacons, page } = browser()
    const client = createClient({
      apiKey: 'dp_test',
      host: HOST,
      fetch: fakeServer().fetch,
      remotePolicy: false,
    })
    await client.shutdown()
    page.dispatchEvent(new Event('pagehide'))
    expect(beacons).toHaveLength(0)
  })

  const start = (options: Partial<DataplotOptions> = {}) => {
    const server = fakeServer()
    const client = createClient({
      apiKey: 'dp_test',
      host: HOST,
      fetch: server.fetch,
      remotePolicy: false,
      ...options,
    })
    return { client, server }
  }

  it('knows the page, the screen and the campaign, but not the query', async () => {
    browser()
    const { client, server } = start()
    client.track('a')
    await client.flush()
    expect(server.events()[0]?.context).toEqual({
      library: 'dataplot-web',
      library_version: VERSION,
      platform: 'web',
      device_type: 'tablet',
      viewport_width: 390,
      viewport_height: 844,
      language: 'da-DK',
      timezone: expect.any(String),
      page_host: 'shop.test',
      page_path: '/pricing',
      referrer_host: 'search.test',
      utm_source: 'newsletter',
      session_id: expect.any(String),
    })
    expect(JSON.stringify(server.events())).not.toContain('ada@example.com')
  })

  it('sends each page once, also without loading a document', async () => {
    const { history } = browser()
    const { client, server } = start({ pageViews: true })
    history.replaceState({}, '', '/pricing?tab=2')
    history.pushState({}, '', '/docs')
    await client.flush()
    expect(server.events()).toMatchObject([
      { event: 'page_viewed', context: { page_path: '/pricing', event_name: 'Page viewed' } },
      { event: 'page_viewed', context: { page_path: '/docs' } },
    ])
    expect(server.events()).toHaveLength(2)
  })
})

describe('on a server', () => {
  it('does nothing, so that frameworks can render', async () => {
    const server = fakeServer()
    const client = createClient({
      apiKey: 'dp_test',
      host: HOST,
      fetch: server.fetch,
      pageViews: true,
    })
    client.track('a')
    await client.flush()
    expect(server.asked() + server.requests.length).toBe(0)
  })
})
