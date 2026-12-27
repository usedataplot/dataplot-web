import type { EventBatch, TrackedEvent } from '@dataplot/protocol'
import { type CollectionRules, POLICY_PRESETS } from '@dataplot/protocol/policy'

export interface Request {
  url: string
  headers: Record<string, string>
  body: EventBatch
}

type Respond = (body: EventBatch, attempt: number) => Response | Promise<Response>

export const accepted: Respond = (body) =>
  Response.json({ accepted: body.events.length, rejected: [] }, { status: 202 })

/**
 * A stand-in for the ingestion API: records every batch and answers with `respond`. `policy` is
 * what the project has chosen, or a response of its own.
 */
export function fakeServer(
  respond: Respond = accepted,
  policy: Partial<CollectionRules> | (() => Response | Promise<Response>) = {},
) {
  const requests: Request[] = []
  let asked = 0
  const fetch = async (url: string | URL | globalThis.Request, init?: RequestInit) => {
    if (String(url).endsWith('/v1/config')) {
      asked += 1
      if (typeof policy === 'function') return policy()
      return Response.json({ policy: { ...POLICY_PRESETS.balanced, ...policy } })
    }
    const body = JSON.parse(String(init?.body)) as EventBatch
    requests.push({ url: String(url), headers: init?.headers as Record<string, string>, body })
    return respond(body, requests.length)
  }
  return {
    fetch: fetch as typeof globalThis.fetch,
    requests,
    /** How often the policy was asked for. */
    asked: () => asked,
    events: (): TrackedEvent[] => requests.flatMap((request) => request.body.events),
  }
}
