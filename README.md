<p align="center">
  <a href="https://github.com/usedataplot/dataplot-web">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/usedataplot/dataplot-web/main/.github/assets/logo-on-dark.png">
      <img alt="DataPlot" src="https://raw.githubusercontent.com/usedataplot/dataplot-web/main/.github/assets/logo-on-light.png" width="260">
    </picture>
  </a>
</p>

<h1 align="center">DataPlot for the web</h1>

<p align="center">Know what people do on your website or in your web app, with privacy rules built in.</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@usedataplot/web"><img alt="npm version" src="https://img.shields.io/npm/v/@usedataplot/web?style=flat-square&color=5e6ad2&labelColor=1f2937"></a>
  <a href="https://github.com/usedataplot/dataplot-web/actions/workflows/ci.yml"><img alt="Tests" src="https://img.shields.io/github/actions/workflow/status/usedataplot/dataplot-web/ci.yml?branch=main&style=flat-square&label=tests&labelColor=1f2937"></a>
  <a href="https://www.npmjs.com/package/@usedataplot/web?activeTab=dependencies"><img alt="No dependencies" src="https://img.shields.io/badge/dependencies-0-5e6ad2?style=flat-square&labelColor=1f2937"></a>
  <a href="https://github.com/usedataplot/dataplot-web/blob/main/LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-5e6ad2?style=flat-square&labelColor=1f2937"></a>
</p>

> **Early days.** DataPlot is in development and not open to everybody yet. Until 1.0, a new minor version
> may change the API. The [changelog](https://github.com/usedataplot/dataplot-web/blob/main/CHANGELOG.md) says what to do then.

- **Small.** One file, no dependencies, and nothing that can break your page: no method throws.
- **Private by default.** It asks your project what it may collect, before it reads or stores anything.
- **Reliable.** Events survive reloads, lost connections and closed tabs, and are never counted twice.
- **Typed.** Written in TypeScript. Works with every framework, and does nothing during server rendering.

## Install

```sh
npm install @usedataplot/web
```

## Quick start

Do this once, where your app starts. The key and the host are on the setup page of your project.

```ts
import { identify, initialize, track } from '@usedataplot/web'

initialize({ apiKey: 'dp_…', host: 'https://…', pageViews: true })

track('button_clicked', { button_name: 'upgrade' })
identify('user_123', { plan: 'pro' })
```

`pageViews` records every page, also in single-page apps. `createClient(options)` gives a client of your own, with the same methods. On a server, as in
server-side rendering, both do nothing: use
[`@usedataplot/server`](https://www.npmjs.com/package/@usedataplot/server) there.

There is a [small shop](https://github.com/usedataplot/dataplot-web/tree/main/example) to try it in.

## Events with a name

```ts
track({
  id: 'checkout_completed', // what reports use: never change it
  name: 'Checkout completed', // what your team reads
  description: 'The payment went through',
  properties: { total: 49 },
})
```

`track('checkout_completed', { total: 49 })` does the same without the words. Leave out `id` and it
is made from the name.

## What it collects

Each project has a data policy, chosen in DataPlot under **Data and privacy**: made for the EU,
balanced (the default) or everything, with every setting to change one by one. The SDK asks for it
when it starts. Code can make it stricter, never looser:

```ts
initialize({ apiKey, host, policy: 'eu' })
initialize({ apiKey, host, policy: { location: 'country', technical: false, blocked: ['email'] } })
```

Until it knows the policy, the SDK reads nothing from the device, stores nothing and sends nothing.
What you track in the meantime waits in memory. DataPlot applies the policy again when an event
arrives, and works out the country there.

### Asking for consent

Where the policy asks people first (visitors from Europe, unless you turn that off), nothing is stored or
sent until they agree:

```ts
import { denyConsent, grantConsent, initialize } from '@usedataplot/web'

initialize({ apiKey, host, onConsentNeeded: () => showBanner() })

acceptButton.onclick = () => grantConsent() // also sends what waited
declineButton.onclick = () => denyConsent() // stops, and forgets who they are
```

The answer is remembered. `consent()` says `granted`, `denied`, `needed`, `not_needed` or `unknown`.

A policy helps you follow the law. It does not do it for you: what you must ask and tell people
depends on where they are and what you use the data for.

## Methods

| Method | Does |
|---|---|
| `track(event, properties?)` | Records an event. Properties are copied when you call it |
| `identify(userId, traits?)` | Sends `$identify`; later events carry `user_id` |
| `group(groupId, traits?)` | Sends `$group`; later events carry `context.group_id` |
| `reset()` | Forgets the user and group and starts a new anonymous ID. Call it on sign-out |
| `grantConsent()`, `denyConsent()`, `consent()` | The person's answer, and whether to ask |
| `optOut()`, `optIn()`, `hasOptedOut()` | Stops and restarts collection on this device. Remembered |
| `flush()` | Sends everything waiting now |
| `shutdown()` | Sends what is left and stops |
| `configure(options)` | Changes options after `initialize` |
| `debug(on?)` | Logs what the SDK does to the console |

No method throws or rejects, even when the API cannot be reached.

## Options

| Option | Default | |
|---|---|---|
| `apiKey` | required | A project's write key. It is public: it can only send events |
| `host` | required | The address events are sent to. The setup page in DataPlot shows yours |
| `pageViews` | `false` | Send `page_viewed` for every page, also in single-page apps |
| `policy` | the project's | A preset or single settings. Only makes it stricter |
| `remotePolicy` | `true` | Ask DataPlot for the project's policy. When off, only `policy` decides here |
| `onConsentNeeded` | | Called once when this person has to be asked |
| `storage` | `localStorage` | `'localStorage'`, `'memory'` or your own `{ getItem, setItem, removeItem }` |
| `context` | | Sent with every event, such as `{ app_version: '1.2.0' }` |
| `flushAt` | `20` | Send once this many events are waiting (at most 500) |
| `flushInterval` | `5000` | Send waiting events after this many milliseconds |
| `maxQueueSize` | `1000` | Most events kept while offline; the oldest are dropped first |
| `timeout` | `10000` | Milliseconds before a request is abandoned and retried |
| `debug` | `false` | Log to the console |
| `fetch` | global `fetch` | The function to send with |

## How it sends

- Sends batches of up to 500 events to `POST {host}/v1/events`.
- Retries `5xx`, `408`, `429` (after `Retry-After`) and network errors with exponential
  backoff and jitter, keeping each event's `event_id` so the server can deduplicate.
  `413` splits the batch, `401` stops sending until `configure` gives a new key, `402`
  drops the batch and pauses for five minutes, and other `4xx` drop it.
- Keeps unsent events and the anonymous ID in `localStorage`, so they survive a reload, and sends
  what is left with `navigator.sendBeacon` when the page is hidden or closed.
- Tabs of one site share the stored queue. If several are offline and closed before
  sending, one can overwrite what another had waiting.
- Identifying a different user on the same device starts a new anonymous ID, as one
  anonymous ID never moves between people.

## Other platforms

There are SDKs for [Node.js](https://github.com/usedataplot/dataplot-server), [React
Native](https://github.com/usedataplot/dataplot-react-native),
[Swift](https://github.com/usedataplot/dataplot-swift),
[Kotlin](https://github.com/usedataplot/dataplot-kotlin),
[Flutter](https://github.com/usedataplot/dataplot-flutter),
[Python](https://github.com/usedataplot/dataplot-python),
[Go](https://github.com/usedataplot/dataplot-go), [PHP](https://github.com/usedataplot/dataplot-php),
[Ruby](https://github.com/usedataplot/dataplot-ruby),
[Java](https://github.com/usedataplot/dataplot-java),
[.NET](https://github.com/usedataplot/dataplot-dotnet),
[Unity](https://github.com/usedataplot/dataplot-unity) and [Unreal
Engine](https://github.com/usedataplot/dataplot-unreal) too.

## Help and contributing

Found a bug, or missing something? [Open an issue](https://github.com/usedataplot/dataplot-web/issues).
Pull requests are welcome: [how to contribute](https://github.com/usedataplot/dataplot-web/blob/main/CONTRIBUTING.md).
What changed in each version is in the
[changelog](https://github.com/usedataplot/dataplot-web/blob/main/CHANGELOG.md).

## License

[MIT](https://github.com/usedataplot/dataplot-web/blob/main/LICENSE)
