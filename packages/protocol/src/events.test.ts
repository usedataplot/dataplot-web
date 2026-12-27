import { describe, expect, it } from 'vitest'
import fixtures from '../fixtures/events.json' with { type: 'json' }
import { correctedTimestamp, validateEvent } from './events.ts'

// The same fixtures run against the Go ingestion service, so both apply the same rules.
describe('event fixtures', () => {
  const receivedAt = new Date(fixtures.received_at)

  for (const fixture of fixtures.cases) {
    it(fixture.name, () => {
      const result = validateEvent(fixture.event, receivedAt)
      if (fixture.valid) {
        if (!result.ok) throw new Error(`rejected: ${result.code}`)
        expect(correctedTimestamp(result.event, receivedAt).toISOString()).toBe(fixture.timestamp)
      } else {
        expect(result.ok ? 'accepted' : result.code).toBe(fixture.code)
      }
    })
  }
})
