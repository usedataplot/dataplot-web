import {
  type ClientOptions,
  DataplotClient,
  getShared,
  type KeyValueStorage,
  memoryStorage,
  setShared,
} from '@dataplot/sdk-core'
import { browser, isBrowser, LIBRARY, VERSION, watchPages } from './browser.ts'

export {
  type ClientOptions,
  type CollectionRules,
  type ConfigurableOptions,
  type ConsentStatus,
  configure,
  consent,
  type DataplotClient,
  debug,
  denyConsent,
  type EventInfo,
  flush,
  grantConsent,
  group,
  hasOptedOut,
  identify,
  type KeyValueStorage,
  optIn,
  optOut,
  type PolicyPreset,
  type Properties,
  reset,
  shutdown,
  track,
} from '@dataplot/sdk-core'
export { VERSION } from './browser.ts'

export interface DataplotOptions extends ClientOptions {
  /** Send `page_viewed` for this page and each one after it, also in single-page apps. Default off. */
  pageViews?: boolean
  /**
   * Where the anonymous ID, the person's choice and unsent events are kept. Default `localStorage`.
   * With `memory` nothing stays on the device, and everybody is new on every page.
   */
  storage?: 'localStorage' | 'memory' | KeyValueStorage
}

/** A client of your own, for when one per app is not enough (several projects, tests). */
export function createClient(options: DataplotOptions): DataplotClient {
  if (!isBrowser()) return serverSide()
  const client = new DataplotClient(options, browser(options.storage))
  if (options.pageViews) {
    try {
      watchPages(() => client.track({ id: 'page_viewed', name: 'Page viewed' }))
    } catch {
      // Without page views, then: the page itself must keep working.
    }
  }
  return client
}

/** For frameworks that also run this on a server: there it neither collects nor sends. */
function serverSide(): DataplotClient {
  const client = new DataplotClient(
    { apiKey: 'none', host: 'none', remotePolicy: false },
    {
      library: LIBRARY,
      version: VERSION,
      name: 'web',
      storage: memoryStorage(),
      facts: () => ({}),
    },
  )
  client.optOut()
  return client
}

/**
 * Starts the shared client that `track`, `identify` and the rest use. Do it once, where your app
 * starts. Calling it again only changes options such as `apiKey` and `flushAt`.
 */
export function initialize(options: DataplotOptions): DataplotClient {
  const running = getShared()
  if (!running) return setShared(createClient(options))
  running.configure(options)
  return running
}
