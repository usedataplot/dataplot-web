import type { Platform, Properties } from '@dataplot/sdk-core'
import { browserStorage, type KeyValueStorage, memoryStorage } from '@dataplot/sdk-core'

export const LIBRARY = 'dataplot-web'
/** Kept equal to `version` in package.json by a test. */
export const VERSION = '0.1.1'

const CAMPAIGN = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content']

/** What newer or only some browsers have. */
type SomeNavigator = Navigator & {
  globalPrivacyControl?: boolean
  deviceMemory?: number
  connection?: { effectiveType?: string }
}

/** Frameworks render on a server too. There the SDK does nothing. */
export const isBrowser = (): boolean =>
  typeof window !== 'undefined' && typeof document !== 'undefined'

function hostOf(url: string): string | undefined {
  try {
    return new URL(url).host || undefined
  } catch {
    return undefined
  }
}

const matches = (query: string) =>
  typeof matchMedia === 'function' ? matchMedia(query).matches : undefined

/**
 * Everything the page can tell. The core throws away what the policy does not allow, before
 * anything is stored or sent. The ingestion service adds the browser, system and country.
 */
function facts(): Properties {
  const { location, screen, devicePixelRatio, innerWidth, innerHeight } = window
  const navigator = window.navigator as SomeNavigator | undefined
  const referrer = hostOf(document.referrer) === location?.host ? '' : document.referrer
  const parameters = new URLSearchParams(location?.search)
  const known: Properties = {
    // An iPad says it is a Mac, but no Mac has a touch screen.
    device_type:
      navigator?.userAgent?.includes('Macintosh') && navigator.maxTouchPoints > 1
        ? 'tablet'
        : undefined,
    screen_width: screen?.width,
    screen_height: screen?.height,
    viewport_width: innerWidth,
    viewport_height: innerHeight,
    pixel_ratio: devicePixelRatio,
    language: navigator?.language,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    page_host: location?.host,
    page_path: location?.pathname,
    page_url: location?.href,
    page_title: document.title,
    referrer,
    referrer_host: hostOf(referrer),
    cpu_cores: navigator?.hardwareConcurrency,
    memory_gb: navigator?.deviceMemory,
    connection_type: navigator?.connection?.effectiveType,
    color_scheme: matches('(prefers-color-scheme: dark)') ? 'dark' : 'light',
    touch: matches('(pointer: coarse)'),
    ...Object.fromEntries(CAMPAIGN.map((name) => [name, parameters.get(name)?.slice(0, 200)])),
  }
  return Object.fromEntries(
    Object.entries(known).filter(([, value]) => value !== undefined && value !== ''),
  )
}

export function browser(option: 'localStorage' | 'memory' | KeyValueStorage | undefined): Platform {
  const storage =
    typeof option === 'object'
      ? option
      : option === 'memory'
        ? memoryStorage()
        : (browserStorage() ?? memoryStorage())
  return {
    library: LIBRARY,
    version: VERSION,
    name: 'web',
    storage,
    facts,
    gpc: () => (navigator as SomeNavigator).globalPrivacyControl === true,
    attach({ leave, flush }) {
      const onHide = () => {
        if (document.visibilityState === 'hidden') leave()
      }
      const onOnline = () => void flush()
      document.addEventListener('visibilitychange', onHide)
      window.addEventListener('pagehide', leave)
      window.addEventListener('online', onOnline)
      return () => {
        document.removeEventListener('visibilitychange', onHide)
        window.removeEventListener('pagehide', leave)
        window.removeEventListener('online', onOnline)
      }
    },
  }
}

/** Calls `onPage` for this page and for every one after it, also when no document is loaded. */
export function watchPages(onPage: () => void): void {
  let current: string | undefined
  const check = () => {
    if (window.location.pathname === current) return
    current = window.location.pathname
    onPage()
  }
  for (const method of ['pushState', 'replaceState'] as const) {
    const original = window.history[method]
    window.history[method] = function (...args) {
      original.apply(this, args)
      check()
    }
  }
  window.addEventListener('popstate', check)
  check()
}
