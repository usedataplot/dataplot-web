/** Where the SDK keeps its anonymous ID, identity, opt-out and unsent events. */
export interface KeyValueStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export function memoryStorage(): KeyValueStorage {
  const items = new Map<string, string>()
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => {
      items.set(key, value)
    },
    removeItem: (key) => {
      items.delete(key)
    },
  }
}

/**
 * The browser's `localStorage`, or nothing if there is none or it refuses writes
 * (Safari's private mode, storage turned off, a full quota).
 */
export function browserStorage(): KeyValueStorage | undefined {
  try {
    const storage = globalThis.localStorage
    if (!storage) return undefined
    const probe = 'dataplot:probe'
    storage.setItem(probe, '1')
    storage.removeItem(probe)
    return storage
  } catch {
    return undefined
  }
}

/** Reads and writes JSON, and never throws: storage that fails behaves like empty storage. */
export class SafeStorage {
  readonly #storage: KeyValueStorage

  constructor(storage: KeyValueStorage) {
    this.#storage = storage
  }

  read<T>(key: string): T | undefined {
    try {
      const value = this.#storage.getItem(key)
      return value === null ? undefined : (JSON.parse(value) as T)
    } catch {
      return undefined
    }
  }

  write(key: string, value: unknown): void {
    try {
      this.#storage.setItem(key, JSON.stringify(value))
    } catch {
      // A full quota or a storage that went away: keep working from memory.
    }
  }

  remove(key: string): void {
    try {
      this.#storage.removeItem(key)
    } catch {
      // As above.
    }
  }
}
