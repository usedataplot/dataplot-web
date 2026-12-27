import { isTimestamp, validateEvent } from '@dataplot/protocol'
import fixtures from '@dataplot/protocol/fixtures/sdk.json' with { type: 'json' }
import { describe, expect, it } from 'vitest'
import { fakeServer } from './server.ts'

// The scenarios every SDK runs. See the `$comment` in the fixture.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Fails unless `actual` has every field of `expected`, resolving the fixture's placeholders. */
function expectSubset(
  actual: unknown,
  expected: unknown,
  ids: Map<string, unknown>,
  path: string,
): void {
  if (expected === '$absent') {
    expect(actual ?? null, path).toBeNull()
    return
  }
  if (typeof expected === 'string' && expected.startsWith('$anonymous_id')) {
    expect(typeof actual, path).toBe('string')
    if (ids.has(expected)) {
      expect(actual, path).toBe(ids.get(expected))
    } else {
      expect([...ids.values()], `${path} must differ from the other IDs`).not.toContain(actual)
      ids.set(expected, actual)
    }
    return
  }
  if (expected !== null && typeof expected === 'object' && !Array.isArray(expected)) {
    expect(actual, path).toBeTypeOf('object')
    for (const [key, value] of Object.entries(expected)) {
      expectSubset((actual as Record<string, unknown> | null)?.[key], value, ids, `${path}.${key}`)
    }
    return
  }
  expect(actual, path).toEqual(expected)
}

type Call = { method: string; args: unknown[]; mutate?: Record<string, unknown> }

interface Subject {
  flush(): Promise<void>
}

/** Runs every scenario against an SDK. `create` makes a fresh one with empty storage. */
export function describeConformance(
  sdk: { library: string; version: string; publishedVersion: string },
  create: (options: { apiKey: string; host: string; fetch: typeof fetch }) => Subject,
  /** Methods this SDK does not have: scenarios that call them are left out. */
  without: string[] = [],
) {
  describe('SDK conformance fixtures', () => {
    for (const scenario of fixtures.scenarios) {
      if (scenario.calls.some(({ method }) => without.includes(method))) continue
      it(scenario.name, async () => {
        const server = fakeServer()
        const client = create({
          apiKey: 'dp_test',
          host: 'http://ingest.test',
          fetch: server.fetch,
        })
        for (const call of scenario.calls as Call[]) {
          const args = structuredClone(call.args)
          const method = client[call.method as keyof typeof client] as unknown as (
            ...args: unknown[]
          ) => unknown
          method.apply(client, args)
          if (call.mutate) Object.assign(args[1] as object, call.mutate)
        }
        await client.flush()

        const events = server.events()
        expect(events.map((event) => event.event)).toEqual(
          scenario.expect.map((event) => event.event),
        )
        const ids = new Map<string, unknown>()
        scenario.expect.forEach((expected, index) => {
          expectSubset(events[index], expected, ids, `events[${index}]`)
        })

        // every_event, and the ingestion rules (fixtures/events.json).
        expect(new Set(events.map((event) => event.event_id)).size).toBe(events.length)
        for (const event of events) {
          expect(event.event_id).toMatch(UUID)
          expect(isTimestamp(event.timestamp)).toBe(true)
          expect(event.sent_at && isTimestamp(event.sent_at)).toBe(true)
          expect(event.context).toMatchObject({
            library: sdk.library,
            library_version: sdk.version,
          })
          const result = validateEvent(event, new Date())
          expect(result.ok ? 'valid' : result.code).toBe('valid')
        }
      })
    }

    it('reports the package version', () => {
      expect(sdk.version).toBe(sdk.publishedVersion)
    })
  })
}
