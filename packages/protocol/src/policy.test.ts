import { describe, expect, it } from 'vitest'
import fixtures from '../fixtures/policy.json' with { type: 'json' }
import {
  type CollectionRules,
  filterContext,
  POLICY_PRESETS,
  type PolicyPreset,
  strictest,
  withoutBlocked,
} from './policy.ts'

// The same fixtures run against the Go ingestion service, so both apply the same rules.
describe('policy fixtures', () => {
  for (const fixture of fixtures.cases) {
    it(fixture.name, () => {
      const change = ('change' in fixture ? fixture.change : {}) as Partial<CollectionRules>
      const code = ('code' in fixture ? fixture.code : {}) as Partial<CollectionRules>
      const chosen = { ...POLICY_PRESETS[fixture.preset as PolicyPreset], ...change }
      const rules = strictest(chosen as CollectionRules, code)
      expect(filterContext(fixture.context, rules)).toEqual(fixture.expect.context)
      expect(withoutBlocked(fixture.properties, rules.blocked)).toEqual(fixture.expect.properties)
    })
  }
})

describe('presets', () => {
  it('the EU one is the strictest: nothing in it gets looser by adding it to another', () => {
    const { europe: _, ...eu } = POLICY_PRESETS.eu
    expect(strictest(POLICY_PRESETS.everything, eu)).toEqual(eu)
    expect(strictest(POLICY_PRESETS.balanced, eu)).toEqual(eu)
  })
})
