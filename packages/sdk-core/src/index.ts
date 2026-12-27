export type { CollectionRules, PolicyPreset } from '@dataplot/protocol/policy'
export { type ConsentStatus, DataplotClient } from './client.ts'
export {
  copyProperties,
  type EventInfo,
  LIMITS,
  makeEvent,
  type Properties,
  readEvent,
} from './event.ts'
export type { ClientOptions, ConfigurableOptions, SenderOptions } from './options.ts'
export type { Platform } from './platform.ts'
export { Sender } from './sender.ts'
export * from './shared.ts'
export { browserStorage, type KeyValueStorage, memoryStorage } from './storage.ts'
export { uuid } from './uuid.ts'
