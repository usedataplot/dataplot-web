import type { CollectionRules, PolicyPreset } from '@dataplot/protocol/policy'
import { LIMITS, type Properties } from './event.ts'

export interface SenderOptions {
  /** A project's write key, `dp_…`. It is public: it can only send events. */
  apiKey: string
  /** The address events are sent to. The setup page in DataPlot shows yours. */
  host: string
  /** Send as soon as this many events are waiting. Default 20, at most 500. */
  flushAt?: number
  /** Send waiting events after this many milliseconds. Default 5000. */
  flushInterval?: number
  /** Most events kept while they cannot be sent; the oldest go first. Default 1000. */
  maxQueueSize?: number
  /** Give up on a request after this many milliseconds and retry it. Default 10000. */
  timeout?: number
  /** Log what the SDK does to the console. Default off. */
  debug?: boolean
  /** The `fetch` to send with. Defaults to the global one. */
  fetch?: typeof fetch
}

export interface ClientOptions extends SenderOptions {
  /**
   * What may be collected: a preset (`'eu'`, `'balanced'` or `'everything'`), or single settings
   * such as `{ location: 'country', blocked: ['email'] }`. It can only make the policy chosen in
   * DataPlot stricter: the stricter of the two always applies.
   */
  policy?: PolicyPreset | Partial<CollectionRules>
  /**
   * Whether to ask DataPlot for the project's policy when starting. Default on. When off, only
   * `policy` decides what is collected here. DataPlot still removes what the project does not allow.
   */
  remotePolicy?: boolean
  /** Called once if this person has to be asked first. Show your banner here. */
  onConsentNeeded?: () => void
  /** Sent with every event, such as `{ app_version: '1.2.0' }`. */
  context?: Properties
}

/** What `configure` may change after `initialize`. */
export type ConfigurableOptions = Partial<
  Omit<ClientOptions, 'policy' | 'remotePolicy' | 'onConsentNeeded'>
>

/** Options with every default filled in and every number within its limits. */
export type SenderConfig = Required<Omit<SenderOptions, 'fetch'>> & Pick<SenderOptions, 'fetch'>

export const DEFAULT_CONFIG: SenderConfig = {
  apiKey: '',
  host: '',
  flushAt: 20,
  flushInterval: 5000,
  maxQueueSize: 1000,
  timeout: 10_000,
  debug: false,
}

/** The longest a timer can wait. Anything above fires at once. */
const LONGEST_TIMER_MS = 2 ** 31 - 1

/** `value` as a whole number from `min` to `max`, or `fallback` if it is not a number at all. */
function clamp(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(Math.max(Math.floor(value), min), max)
}

/** `config` with the changes on top. What is missing or makes no sense stays as it was. */
export function withOptions(config: SenderConfig, options: Partial<SenderOptions>): SenderConfig {
  const { apiKey, host, debug, fetch } = options
  const next: SenderConfig = {
    apiKey: typeof apiKey === 'string' ? apiKey.trim() : config.apiKey,
    host: typeof host === 'string' && host ? host.replace(/\/+$/, '') : config.host,
    flushAt: clamp(options.flushAt, 1, LIMITS.batchEvents, config.flushAt),
    flushInterval: clamp(options.flushInterval, 0, LONGEST_TIMER_MS, config.flushInterval),
    maxQueueSize: clamp(options.maxQueueSize, 1, 100_000, config.maxQueueSize),
    timeout: clamp(options.timeout, 1, LONGEST_TIMER_MS, config.timeout),
    debug: typeof debug === 'boolean' ? debug : config.debug,
  }
  const send = typeof fetch === 'function' ? fetch : config.fetch
  return send ? { ...next, fetch: send } : next
}
