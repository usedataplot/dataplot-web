import {
  type CollectionConfig,
  type CollectionRules,
  DEFAULT_POLICY,
  POLICY_PRESETS,
} from '@dataplot/protocol/policy'
import type { ClientOptions } from './options.ts'
import { backoff, startTimer, type Timer } from './retry.ts'
import type { Sender } from './sender.ts'

const { europe: _, ...defaults } = DEFAULT_POLICY
/** What applies when a project has not said otherwise. */
export const DEFAULT_RULES: CollectionRules = defaults

/** The `policy` option as single settings. */
export function readPolicy(policy: ClientOptions['policy']): Partial<CollectionRules> {
  if (typeof policy !== 'string') return policy ?? {}
  if (Object.hasOwn(POLICY_PRESETS, policy)) return POLICY_PRESETS[policy]
  // A misspelled policy must not mean "collect more".
  console.warn(`[dataplot] unknown policy "${policy}": using "eu"`)
  return POLICY_PRESETS.eu
}

/** Asks DataPlot what the project allows, and again later if there is no answer. */
export class PolicyRequest {
  readonly #sender: Sender
  readonly #onAnswer: (rules: CollectionRules) => void
  #asking: Promise<void> | undefined
  #timer: Timer | undefined
  #failures = 0
  #isStopped = false

  constructor(sender: Sender, onAnswer: (rules: CollectionRules) => void) {
    this.#sender = sender
    this.#onAnswer = onAnswer
  }

  /** Resolves when there was an answer or a failure; never rejects. */
  ask(): Promise<void> {
    if (this.#sender.isRefused || !this.#sender.isReady) return Promise.resolve()
    this.#asking ??= this.#request()
      .catch((error) => this.#retryLater(error))
      .finally(() => {
        this.#asking = undefined
      })
    return this.#asking
  }

  /** No more asking by itself. */
  stop(): void {
    this.#isStopped = true
    clearTimeout(this.#timer)
  }

  async #request(): Promise<void> {
    const response = await this.#sender.get('/v1/config')
    if (response.status === 401) {
      this.#sender.refuse()
      return
    }
    // An ingestion service from before policies has no such page. Then the default applies.
    if (response.status === 404) {
      this.#onAnswer(DEFAULT_RULES)
      return
    }
    if (!response.ok) throw new Error(`status ${response.status}`)
    const { policy } = (await response.json()) as Partial<CollectionConfig>
    this.#onAnswer({ ...DEFAULT_RULES, ...policy })
  }

  #retryLater(error: unknown): void {
    this.#sender.log('could not get the data policy, will retry', error)
    this.#failures += 1
    clearTimeout(this.#timer)
    if (this.#isStopped) return
    this.#timer = startTimer(() => void this.ask(), backoff(this.#failures))
  }
}
