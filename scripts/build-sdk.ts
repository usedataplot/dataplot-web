/**
 * Builds the SDK in the current folder for npm: one JavaScript file that holds everything, and its
 * types. `packages/sdk-core` and the data policy are inside, so an SDK has no dependencies.
 *
 *   bun build-sdk.ts [--external react-native]
 */
import { execFileSync } from 'node:child_process'
import { globSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative } from 'node:path'

const run = (command: string, args: string[]) =>
  execFileSync(command, args, { stdio: ['inherit', 'ignore', 'inherit'] })

rmSync('dist', { recursive: true, force: true })
run('bun', [
  'build',
  'src/index.ts',
  '--outdir=dist',
  '--format=esm',
  '--target=browser',
  '--minify',
  '--sourcemap=linked',
  ...process.argv.slice(2),
])

/** Our own packages are built in. Their types go in `dist` too, as nobody can install them. */
const coreEntry = createRequire(join(process.cwd(), 'package.json')).resolve('@dataplot/sdk-core')
const policyEntry = createRequire(coreEntry).resolve('@dataplot/protocol/policy')
const PARTS = [
  { source: 'src/index.ts', to: 'dist' },
  { source: coreEntry, to: 'dist/core', name: '@dataplot/sdk-core', entry: 'index' },
  { source: policyEntry, to: 'dist/policy', name: '@dataplot/protocol/policy', entry: 'policy' },
]
const TYPES_ONLY = [
  ...['--ignoreConfig', '--declaration', '--emitDeclarationOnly', '--noEmit', 'false'],
  ...['--strict', '--skipLibCheck', '--target', 'ES2023', '--lib', 'ES2023,DOM'],
  ...['--module', 'NodeNext', '--moduleResolution', 'NodeNext'],
  ...['--allowImportingTsExtensions', '--rewriteRelativeImportExtensions'],
]
for (const { source, to } of PARTS) {
  run('bunx', ['tsc', source, '--outDir', to, '--rootDir', dirname(source), ...TYPES_ONLY])
}

for (const file of globSync('dist/**/*.d.ts')) {
  let types = readFileSync(file, 'utf8').replaceAll(/(from ['"]\.[^'"]*)\.ts(['"])/g, '$1.js$2')
  for (const { to, name, entry } of PARTS) {
    if (!name) continue
    const path = relative(dirname(file), `${to}/${entry}.js`)
    types = types.replaceAll(`'${name}'`, `'${path.startsWith('.') ? path : `./${path}`}'`)
  }
  if (types.includes('@dataplot/')) throw new Error(`${file} needs a package that is not on npm`)
  writeFileSync(file, types)
}
