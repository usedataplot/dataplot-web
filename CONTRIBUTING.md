# Contributing

Thank you for helping. Bug reports, questions and pull requests are all welcome.

## Before you start

For anything larger than a small fix, [open an issue](https://github.com/usedataplot/dataplot-web/issues) first,
so nobody works on something that cannot be merged.

DataPlot is developed in a private repository, and each release is copied here as one commit. So a pull
request is not merged with the button: we bring your change over, credit you in the commit, and it
appears here with the next release. We tell you in the pull request when that happens.

## Work on it

You need [Bun](https://bun.sh) and Node.js 24.

```sh
bun install
bun run check      # everything CI checks: lint, build, types and tests
bun run lint:fix   # formats the code
```

`bunx vitest` runs the tests again whenever you save.

| Where | |
|---|---|
| `src` | What is particular to this SDK |
| [`packages/sdk-core`](packages/sdk-core) | What the SDKs for browsers, servers and React Native share |
| [`packages/protocol`](packages/protocol) | What an event looks like, the policy rules, and the test cases every SDK must pass |

The last two are the same in each of our JavaScript repositories, and built into the one file you install.
A change to them belongs in any one of the repositories: we bring it to the others.

## What we look for

- **It never breaks the app that uses it.** Public methods do not throw, and nothing waits on the
  network.
- **It collects nothing by surprise.** Whatever is read from a device goes through the data policy
  first.
- **All SDKs behave the same.** The cases in [`packages/protocol/fixtures`](packages/protocol/fixtures) run
  against every SDK, in every language, and against the server.
- **No dependencies.**
- **Plain words.** Names and comments say what something is for. A comment explains why, not what.
- **A test** for every change in behavior.
