import {
  type CollectionRules,
  filterContext,
  strictest,
  withoutBlocked,
} from '@dataplot/protocol/policy'
import {
  copyProperties,
  type EventInfo,
  LIMITS,
  makeEvent,
  type Properties,
  readEvent,
} from './event.ts'
import type { ClientOptions, ConfigurableOptions } from './options.ts'
import type { Platform } from './platform.ts'
import { DEFAULT_RULES, PolicyRequest, readPolicy } from './policy.ts'
import { Sender } from './sender.ts'
import { continueSession, endSession } from './session.ts'
import { SafeStorage } from './storage.ts'
import { uuid } from './uuid.ts'

const KEYS = {
  identity: 'dataplot:identity',
  optOut: 'dataplot:opt_out',
  consent: 'dataplot:consent',
}

/**
 * - `not_needed`: the policy does not ask for it.
 * - `needed`: nothing is stored or sent until `grantConsent`.
 * - `unknown`: the policy is still on its way.
 */
export type ConsentStatus = 'granted' | 'denied' | 'needed' | 'not_needed' | 'unknown'

interface Identity {
  anonymous_id: string
  user_id?: string
  group_id?: string
}

/** Something `track`, `identify` or another method asked for, as things were at that moment. */
type Call = (rules: CollectionRules) => void

/**
 * One DataPlot client. Every method catches its own errors and returns normally:
 * analytics must never break or slow down the app that uses it.
 *
 * It asks for the policy first. Until it is known, and until the person has agreed if they have
 * to, calls only wait in memory: nothing is read from the device, stored or sent.
 */
export class DataplotClient {
  readonly #sender: Sender
  readonly #platform: Platform
  readonly #storage: SafeStorage
  /** What the code asks for, which can only be stricter than what the project allows. */
  readonly #ownRules: Partial<CollectionRules>
  readonly #policy: PolicyRequest
  readonly #onConsentNeeded: (() => void) | undefined
  #context: Properties
  #waiting: Call[] = []
  /** What applies here. Undefined until known. */
  #rules: CollectionRules | undefined
  /** Whether what the person chose before has been read. */
  #opened = false
  #choice: 'granted' | 'denied' | undefined
  #optedOut: boolean | undefined
  #saidConsentNeeded = false
  /** Set while collecting. */
  #identity: Identity | undefined
  #isClosed = false
  #detach: (() => void) | undefined

  constructor(options: ClientOptions, platform: Platform) {
    this.#sender = new Sender(options)
    this.#platform = platform
    this.#storage = new SafeStorage(platform.storage)
    this.#onConsentNeeded = options.onConsentNeeded
    this.#context = options.context ?? {}
    this.#ownRules = readPolicy(options.policy)
    this.#policy = new PolicyRequest(this.#sender, (rules) => this.#settle(rules))
    this.#safe(() => {
      this.#detach = platform.attach?.({
        leave: () => this.#safe(() => this.#identity && this.#sender.beacon()),
        flush: () => this.flush(),
      })
      if (platform.opening) platform.opening.then(() => this.#open()).catch(this.#sender.log)
      else this.#open()
      if (options.remotePolicy === false) this.#settle(DEFAULT_RULES)
      else void this.#policy.ask()
    })
  }

  /**
   * Record that something happened. Give it an ID, or a name and description for your team too:
   *
   *     track('checkout_completed', { total: 49 })
   *     track({ name: 'Checkout completed', description: 'The payment went through' })
   */
  track(event: string | EventInfo, properties?: Properties): void {
    this.#safe(() => {
      const read = readEvent(event, properties)
      if (!read) {
        this.#sender.log('dropped an event with an invalid name', event)
        return
      }
      this.#submit(this.#event(read.id, read.properties, read.context))
    })
  }

  /** Say who the person is. Their earlier anonymous events become theirs. */
  identify(userId: string, traits?: Properties): void {
    this.#safe(() => {
      if (typeof userId !== 'string' || !userId || userId.length > LIMITS.nameLength) {
        this.#sender.log(`ignored identify with an invalid user ID: ${String(userId)}`)
        return
      }
      const send = this.#event('$identify', traits)
      this.#submit((rules) => {
        // An anonymous ID belongs to one person: a different user on this device starts over.
        const known = this.#identity?.user_id
        if (known && known !== userId) this.#setIdentity({ anonymous_id: uuid() })
        if (this.#identity) this.#setIdentity({ ...this.#identity, user_id: userId })
        send?.(rules)
      })
    })
  }

  /** Put the person in a group, such as a company. Later events carry `context.group_id`. */
  group(groupId: string, traits?: Properties): void {
    this.#safe(() => {
      if (typeof groupId !== 'string' || !groupId) {
        this.#sender.log(`ignored group with an invalid group ID: ${String(groupId)}`)
        return
      }
      const copy = copyProperties('$group', traits, this.#sender.log)
      const send = this.#event('$group', { ...copy, group_id: groupId })
      this.#submit((rules) => {
        if (this.#identity) this.#setIdentity({ ...this.#identity, group_id: groupId })
        send?.(rules)
      })
    })
  }

  /** Forget the user and group, and start a new anonymous ID. Call it on sign-out. */
  reset(): void {
    this.#safe(() =>
      this.#submit(() => {
        this.#setIdentity({ anonymous_id: uuid() })
        endSession(this.#storage)
      }),
    )
  }

  /** The person said yes: collect from now on, and send what waited for it. Remembered. */
  grantConsent(): void {
    this.#safe(() => {
      this.#choice = 'granted'
      this.#storage.write(KEYS.consent, 'granted')
      this.#advance()
    })
  }

  /** The person said no, or changed their mind: stop, and forget who they are. Remembered. */
  denyConsent(): void {
    this.#safe(() => {
      this.#choice = 'denied'
      this.#forget()
      this.#storage.write(KEYS.consent, 'denied')
    })
  }

  /** Whether the person has to be asked, and what they answered. */
  consent(): ConsentStatus {
    if (this.#choice) return this.#choice
    if (!this.#rules || !this.#opened) return 'unknown'
    return this.#mustAsk(this.#rules) ? 'needed' : 'not_needed'
  }

  /** Stop collecting on this device, and drop anything not yet sent. Remembered. */
  optOut(): void {
    this.#safe(() => {
      this.#optedOut = true
      this.#forget()
      this.#storage.write(KEYS.optOut, true)
    })
  }

  /** Collect again after `optOut`. */
  optIn(): void {
    this.#safe(() => {
      this.#optedOut = false
      this.#storage.remove(KEYS.optOut)
      this.#advance()
    })
  }

  hasOptedOut(): boolean {
    return this.#optedOut === true
  }

  /** Send every waiting event now. Resolves when done; never rejects. */
  async flush(): Promise<void> {
    try {
      await this.#platform.opening
      if (!this.#rules) await this.#policy.ask()
      await this.#sender.flush()
    } catch (error) {
      this.#sender.log(error)
    }
  }

  /** Send what is left and stop. */
  async shutdown(): Promise<void> {
    try {
      this.#isClosed = true
      this.#policy.stop()
      this.#detach?.()
      this.#detach = undefined
      await this.flush()
      await this.#sender.close()
    } catch (error) {
      this.#sender.log(error)
    }
  }

  /** Change options after `initialize`. */
  configure(options: ConfigurableOptions): void {
    this.#safe(() => {
      this.#sender.configure(options)
      if (options.context) this.#context = options.context
      if (!this.#rules) void this.#policy.ask()
    })
  }

  /** Turn console logging on or off. */
  debug(on = true): void {
    this.#safe(() => this.#sender.configure({ debug: on }))
  }

  // Starting

  /** Reads what the person chose earlier. A choice made since then wins. */
  #open(): void {
    this.#opened = true
    this.#optedOut ??= this.#storage.read<boolean>(KEYS.optOut) === true
    const choice = this.#storage.read<string>(KEYS.consent)
    if (choice === 'granted' || choice === 'denied') this.#choice ??= choice
    if (this.#isRefused()) this.#waiting = []
    this.#advance()
  }

  /** The project's policy is known. The stricter of it and the code's own applies. */
  #settle(chosen: CollectionRules): void {
    this.#rules = strictest(chosen, this.#ownRules)
    this.#sender.log('data policy', this.#rules)
    this.#advance()
  }

  #isRefused(): boolean {
    return this.#optedOut === true || this.#choice === 'denied'
  }

  #mustAsk(rules: CollectionRules): boolean {
    return rules.consent || (rules.gpc && this.#platform.gpc?.() === true)
  }

  /** Starts collecting, if everything that has to be settled first is. */
  #advance(): void {
    const rules = this.#rules
    if (!rules || !this.#opened || this.#identity || this.#isRefused()) return
    if (this.#mustAsk(rules) && this.#choice !== 'granted') {
      this.#sayConsentNeeded()
      return
    }
    const identity = this.#storage.read<Identity>(KEYS.identity)
    this.#setIdentity(
      typeof identity?.anonymous_id === 'string' ? identity : { anonymous_id: uuid() },
    )
    this.#sender.open(this.#storage)
    const calls = this.#waiting
    this.#waiting = []
    for (const call of calls) call(rules)
  }

  #sayConsentNeeded(): void {
    if (this.#saidConsentNeeded) return
    this.#saidConsentNeeded = true
    const callback = this.#onConsentNeeded
    // Not right away: `initialize` may not have returned yet.
    if (callback) void Promise.resolve().then(() => this.#safe(callback))
    else {
      console.warn(
        '[dataplot] nothing is collected until this person agrees: call grantConsent() or denyConsent()',
      )
    }
  }

  // Collecting

  /** An event as things are now. What the policy allows of it is decided once that is known. */
  #event(
    name: string,
    properties: Properties | null | undefined,
    context: Properties = {},
  ): Call | undefined {
    const copy = copyProperties(name, properties, this.#sender.log)
    if (copy === undefined) return undefined
    const facts = { ...this.#platform.facts(), ...this.#context }
    const now = new Date()
    return (rules) => {
      if (!this.#identity) return
      const { anonymous_id, user_id, group_id } = this.#identity
      const event = makeEvent(
        {
          event: name,
          anonymousId: anonymous_id,
          userId: user_id,
          timestamp: now.toISOString(),
          properties: copy && withoutBlocked(copy, rules.blocked),
          context: {
            ...filterContext({ ...facts, ...this.#session(facts, now, rules) }, rules),
            library: this.#platform.library,
            library_version: this.#platform.version,
            platform: this.#platform.name,
            ...(group_id ? { group_id } : {}),
            ...context,
          },
        },
        this.#sender.log,
      )
      if (event) this.#sender.add(event)
    }
  }

  /** The visit the event belongs to, and the campaign that started it. */
  #session(facts: Properties, now: Date, rules: CollectionRules): Properties {
    if (!rules.session) return {}
    const campaign = Object.entries(facts).filter(([field]) => field.startsWith('utm_'))
    return continueSession(
      this.#storage,
      now.getTime(),
      rules.campaign ? Object.fromEntries(campaign) : {},
    )
  }

  /** Does it now if we may, and otherwise keeps it until we know. */
  #submit(call: Call | undefined): void {
    if (!call || this.#isRefused()) return
    if (this.#isClosed) {
      this.#sender.log('dropped a call: the client was shut down')
      return
    }
    if (this.#identity && this.#rules) {
      call(this.#rules)
      return
    }
    this.#waiting.push(call)
    if (this.#waiting.length > this.#sender.maxQueueSize) this.#waiting.shift()
  }

  #setIdentity(identity: Identity): void {
    this.#identity = identity
    this.#storage.write(KEYS.identity, identity)
  }

  /** Leaves nothing on the device but the choice itself. */
  #forget(): void {
    this.#waiting = []
    this.#identity = undefined
    this.#sender.clear()
    this.#storage.remove(KEYS.identity)
    endSession(this.#storage)
  }

  #safe(fn: () => void): void {
    try {
      fn()
    } catch (error) {
      this.#sender.log(error)
    }
  }
}
