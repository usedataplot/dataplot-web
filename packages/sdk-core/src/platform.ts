import type { Properties } from './event.ts'
import type { KeyValueStorage } from './storage.ts'

/** What differs between a browser and a phone. */
export interface Platform {
  library: string
  version: string
  name: 'web' | 'ios' | 'android'
  storage: KeyValueStorage
  /** Until this is done, `storage` cannot be read. */
  opening?: Promise<void> | undefined
  /** What can be known right now, whether or not the policy allows it. */
  facts(): Properties
  /** Whether the browser sends Global Privacy Control. */
  gpc?(): boolean
  /** Calls `client` when the app closes or comes back. Returns how to stop. */
  attach?(client: { leave(): void; flush(): Promise<void> }): () => void
}
