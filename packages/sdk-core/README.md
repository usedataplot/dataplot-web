# Core

What the SDKs for browsers and phones share, and the sending that the one for servers uses too. It is
built into each of them, and not published on its own.

| File | |
|---|---|
| `client.ts` | One client: every public method, consent, and who the person is |
| `shared.ts` | The same methods as plain functions, for the one client most apps need |
| `policy.ts` | Asks DataPlot what the project allows |
| `session.ts` | Which events belong to one visit |
| `event.ts` | Makes an event out of what `track` was given |
| `sender.ts`, `retry.ts` | Batches, retries and pauses |
| `options.ts` | Every option, its default and its limits |
| `platform.ts` | What a platform has to provide: its facts, its storage, and when it closes |
| `storage.ts` | Storage that may be missing, full or refused |
| `test/` | The shared test cases, and a stand-in for the server |

It only uses what browsers, Node.js and React Native all have.
