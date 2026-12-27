import type { ConsentStatus, DataplotClient } from './client.ts'
import type { EventInfo, Properties } from './event.ts'
import type { ConfigurableOptions } from './options.ts'

// The one client most apps need, behind plain functions.

let shared: DataplotClient | undefined

export const getShared = (): DataplotClient | undefined => shared
export function setShared(client: DataplotClient): DataplotClient {
  shared = client
  return client
}

function client(method: string): DataplotClient | undefined {
  if (!shared) console.warn(`[dataplot] call initialize before ${method}`)
  return shared
}

/**
 * Record that something happened. Give it an ID, or a name and description for your team too:
 *
 *     track('checkout_completed', { total: 49 })
 *     track({ name: 'Checkout completed', description: 'The payment went through' })
 */
export const track = (event: string | EventInfo, properties?: Properties): void =>
  client('track')?.track(event, properties)
/** Say who the person is, when they sign in. Their earlier anonymous events become theirs. */
export const identify = (userId: string, traits?: Properties): void =>
  client('identify')?.identify(userId, traits)
/** Put the person in a group, such as a company. Later events carry it. */
export const group = (groupId: string, traits?: Properties): void =>
  client('group')?.group(groupId, traits)
/** Forget the person and start over. Call it when they sign out. */
export const reset = (): void => client('reset')?.reset()
/** The person said yes: collect from now on, and send what waited for it. Remembered. */
export const grantConsent = (): void => client('grantConsent')?.grantConsent()
/** The person said no, or changed their mind: stop, and forget who they are. Remembered. */
export const denyConsent = (): void => client('denyConsent')?.denyConsent()
/** Whether the person has to be asked, and what they answered. */
export const consent = (): ConsentStatus => client('consent')?.consent() ?? 'unknown'
/** Send every waiting event now. */
export const flush = async (): Promise<void> => client('flush')?.flush()
/** Send what is left and stop. */
export const shutdown = async (): Promise<void> => client('shutdown')?.shutdown()
/** Change options after `initialize`. */
export const configure = (options: ConfigurableOptions): void =>
  client('configure')?.configure(options)
/** Log what the SDK does to the console. */
export const debug = (on?: boolean): void => client('debug')?.debug(on)
/** Stop collecting on this device, and drop anything not yet sent. Remembered. */
export const optOut = (): void => client('optOut')?.optOut()
/** Collect again after `optOut`. */
export const optIn = (): void => client('optIn')?.optIn()
export const hasOptedOut = (): boolean => client('hasOptedOut')?.hasOptedOut() ?? false
