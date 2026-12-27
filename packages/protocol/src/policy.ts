// What may be collected about the people who use a customer's product. DataPlot sets it for a
// project, code can narrow it further, and the ingestion service has the last word.
//
// No Zod here: the SDKs bundle this file. The ingestion service (Go) and the Swift SDK have copies
// of their own, and `fixtures/policy.json` keeps them all in step.

/** From least to most. The order is what "stricter" means. */
export const IP_LEVELS = ['none', 'shortened', 'full'] as const
export const LOCATION_LEVELS = ['none', 'country', 'region', 'city'] as const
export const PAGE_LEVELS = ['none', 'path', 'full'] as const
export const DEVICE_LEVELS = ['none', 'basic', 'detailed'] as const

/** What applies to one person. */
export interface CollectionRules {
  /** Keep nothing and send nothing until the person has said yes. */
  consent: boolean
  /** Treat a browser that sends Global Privacy Control as one that has not said yes. */
  gpc: boolean
  ip: (typeof IP_LEVELS)[number]
  location: (typeof LOCATION_LEVELS)[number]
  /** `path`: without the query, the title and the full referrer, which can hold personal data. */
  page: (typeof PAGE_LEVELS)[number]
  /** `basic`: phone or computer, system and browser. `detailed`: also versions and models. */
  device: (typeof DEVICE_LEVELS)[number]
  screen: boolean
  /** Language and time zone. */
  locale: boolean
  /** Where a visit came from: `utm_source` and the like. */
  campaign: boolean
  /** Which events belong to one visit. */
  session: boolean
  /** Processor, memory, connection and the raw user agent. Together they can recognize a device. */
  technical: boolean
  /** Properties with these names are removed, at any depth and however they are capitalized. */
  blocked: string[]
}

/** What a project has chosen. */
export interface DataPolicy extends CollectionRules {
  /** In Europe, whatever is stricter: these rules or the EU preset. */
  europe: boolean
}

export const POLICY_PRESETS = {
  /** Made for the GDPR and the ePrivacy rules: ask first, then collect little. */
  eu: {
    consent: true,
    gpc: true,
    ip: 'none',
    location: 'country',
    page: 'path',
    device: 'basic',
    screen: true,
    locale: true,
    campaign: true,
    session: true,
    technical: false,
    blocked: [],
    europe: true,
  },
  balanced: {
    consent: false,
    gpc: true,
    ip: 'none',
    location: 'region',
    page: 'path',
    device: 'detailed',
    screen: true,
    locale: true,
    campaign: true,
    session: true,
    technical: false,
    blocked: [],
    europe: true,
  },
  everything: {
    consent: false,
    gpc: false,
    ip: 'full',
    location: 'city',
    page: 'full',
    device: 'detailed',
    screen: true,
    locale: true,
    campaign: true,
    session: true,
    technical: true,
    blocked: [],
    europe: true,
  },
} as const satisfies Record<string, DataPolicy>
export type PolicyPreset = keyof typeof POLICY_PRESETS

/** What a project has until somebody chooses. */
export const DEFAULT_POLICY: DataPolicy = POLICY_PRESETS.balanced

const least = <T extends string>(levels: readonly T[], a: T, b: T): T =>
  levels.indexOf(a) <= levels.indexOf(b) ? a : b

/** The stricter of the two, setting by setting. */
export function strictest(a: CollectionRules, b: Partial<CollectionRules>): CollectionRules {
  return {
    consent: a.consent || b.consent === true,
    gpc: a.gpc || b.gpc === true,
    ip: least(IP_LEVELS, a.ip, b.ip ?? a.ip),
    location: least(LOCATION_LEVELS, a.location, b.location ?? a.location),
    page: least(PAGE_LEVELS, a.page, b.page ?? a.page),
    device: least(DEVICE_LEVELS, a.device, b.device ?? a.device),
    screen: a.screen && b.screen !== false,
    locale: a.locale && b.locale !== false,
    campaign: a.campaign && b.campaign !== false,
    session: a.session && b.session !== false,
    technical: a.technical && b.technical !== false,
    blocked: [...new Set([...a.blocked, ...(b.blocked ?? [])])],
  }
}

/** The EU, the rest of the EEA, the United Kingdom and Switzerland: much the same rules. */
export const EUROPE =
  'AT BE BG CH CY CZ DE DK EE ES FI FR GB GR HR HU IE IS IT LI LT LU LV MT NL NO PL PT RO SE SI SK'.split(
    ' ',
  )

/** Every fact the SDKs and the ingestion service add by themselves, and what allows it. */
export const CONTEXT_FIELDS = {
  country: ['location', 'country'],
  region: ['location', 'region'],
  city: ['location', 'city'],
  device_type: ['device', 'basic'],
  os_name: ['device', 'basic'],
  browser_name: ['device', 'basic'],
  os_version: ['device', 'detailed'],
  browser_version: ['device', 'detailed'],
  device_brand: ['device', 'detailed'],
  device_model: ['device', 'detailed'],
  screen_width: ['screen'],
  screen_height: ['screen'],
  viewport_width: ['screen'],
  viewport_height: ['screen'],
  pixel_ratio: ['screen'],
  language: ['locale'],
  timezone: ['locale'],
  page_host: ['page', 'path'],
  page_path: ['page', 'path'],
  referrer_host: ['page', 'path'],
  page_url: ['page', 'full'],
  page_title: ['page', 'full'],
  referrer: ['page', 'full'],
  utm_source: ['campaign'],
  utm_medium: ['campaign'],
  utm_campaign: ['campaign'],
  utm_term: ['campaign'],
  utm_content: ['campaign'],
  session_id: ['session'],
  ip: ['ip', 'shortened'],
  user_agent: ['technical'],
  cpu_cores: ['technical'],
  memory_gb: ['technical'],
  connection_type: ['technical'],
  color_scheme: ['technical'],
  touch: ['technical'],
} as const satisfies Record<string, readonly [keyof CollectionRules, string?]>
export type ContextField = keyof typeof CONTEXT_FIELDS

const LEVELS: Partial<Record<keyof CollectionRules, readonly string[]>> = {
  ip: IP_LEVELS,
  location: LOCATION_LEVELS,
  page: PAGE_LEVELS,
  device: DEVICE_LEVELS,
}

export function allows(rules: CollectionRules, field: ContextField): boolean {
  const [setting, needed] = CONTEXT_FIELDS[field] as readonly [keyof CollectionRules, string?]
  const levels = LEVELS[setting]
  if (!levels || needed === undefined) return rules[setting] === true
  return levels.indexOf(String(rules[setting])) >= levels.indexOf(needed)
}

type Json = Record<string, unknown>

/** What may be kept of an event's context. Fields we do not know are the customer's own, and stay. */
export function filterContext(context: Json, rules: CollectionRules): Json {
  return Object.fromEntries(
    Object.entries(context).filter(
      ([field]) => !Object.hasOwn(CONTEXT_FIELDS, field) || allows(rules, field as ContextField),
    ),
  )
}

/** `value` without the blocked names, at any depth. */
export function withoutBlocked<T>(value: T, blocked: string[]): T {
  if (blocked.length === 0) return value
  const names = new Set(blocked.map((name) => name.toLowerCase()))
  const clean = (part: unknown): unknown => {
    if (Array.isArray(part)) return part.map(clean)
    if (part === null || typeof part !== 'object') return part
    return Object.fromEntries(
      Object.entries(part)
        .filter(([name]) => !names.has(name.toLowerCase()))
        .map(([name, child]) => [name, clean(child)]),
    )
  }
  return clean(value) as T
}

/** Answers `GET /v1/config`: the rules for whoever asks, with Europe already taken into account. */
export interface CollectionConfig {
  policy: CollectionRules
}
