# Protocol

What every SDK and the server agree on. It is not published on its own.

| | |
|---|---|
| `src/events.ts` | What an event looks like, its limits, and why one is rejected |
| `src/policy.ts` | What may be collected, and which facts each setting allows |
| `fixtures/events.json` | Events that must be accepted or rejected |
| `fixtures/policy.json` | What each policy leaves of an event |
| `fixtures/sdk.json` | Calls to an SDK, and what must reach the server |

The fixtures are plain JSON, so SDKs in other languages run them too. The first line of each explains how
to read it.
