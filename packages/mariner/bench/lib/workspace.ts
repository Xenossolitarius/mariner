import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { APPS, CLI, DIST, HEAVY_APPS, PKG_DIR, REPO_ROOT, ROOT_BASE, SLOW_APP, WORKSPACE } from './config'

// The bench's workspace: the playground's ssr fleet copied (their sources; each app's `node_modules` a dir of its own
// whose entries link the playground app's, so its Vite cache is the copy's, never the playground's) and the bench's
// slow app, built with the built CLI into `dist/bench`. Never `pnpm install` here: the links are enough

const SKIP = new Set(['node_modules', '.mariner', 'dist', '.vite', '.vite-temp'])
/** What the copies' `node_modules` leave out of the playground app's: caches and bins */
const SKIP_MODULES = new Set(['.vite', '.vite-temp', '.bin', '.mariner', '.modules.yaml'])

const copyDir = (from: string, to: string) => {
  fs.mkdirSync(to, { recursive: true })
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue
    const source = path.join(from, entry.name)
    if (entry.isDirectory()) copyDir(source, path.join(to, entry.name))
    else if (entry.isFile()) fs.copyFileSync(source, path.join(to, entry.name))
  }
}

/**
 * An app's `node_modules` in the workspace: a link per package of a playground app's (a scope's dir linked as a
 * whole): the copy's own, or for a heavy app the playground app of its framework's
 */
const linkModules = (app: string, from = app) => {
  const source = path.join(REPO_ROOT, 'playground', from, 'node_modules')
  const to = path.join(WORKSPACE, app, 'node_modules')
  fs.mkdirSync(to, { recursive: true })
  for (const entry of fs.readdirSync(source)) {
    if (SKIP_MODULES.has(entry)) continue
    fs.symlinkSync(fs.realpathSync(path.join(source, entry)), path.join(to, entry), 'junction')
  }
}

/** The slow app: no framework, `ssr`; its render waits `props.delay` ms, its client-only mount's `ready` too */
const DRIFT = {
  'mariner.config.js': `// The bench's slow app (packages/mariner/bench): its render waits props.delay ms
export default { mariner: '${SLOW_APP}', ssr: true }
`,
  'navigator.js': `import { defineNavigator, escapeHtml, resolveTarget } from 'mariner-fe/navigator'

const wait = (ms, signal) =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true })
  })

const html = (props) =>
  '<section class="drift"><h2>Drift</h2><p data-testid="drift-status">rendered after ' +
  escapeHtml(props.delay ?? 0) +
  ' ms</p></section>'

const handle = (element) => ({ update: () => {}, unmount: () => element.replaceChildren() })

export const navigator = defineNavigator({
  mount(target, props = {}) {
    const element = resolveTarget(target)
    // Client-only: the app's data takes as long in the browser as its render on the server
    const ready = wait(props.delay ?? 0).then(() => {
      element.innerHTML = html(props)
    })
    return { ...handle(element), ready }
  },
  async render(props = {}, context) {
    await wait(props.delay ?? 0, context?.signal)
    return { html: html(props) }
  },
  hydrate: (target) => handle(resolveTarget(target)),
})
`,
}

/** The rows of a heavy app: `rows` of them, each `work` rounds of a 32-bit hash (deterministic), its cells' text */
const ROWS_CODE = `const PORTS = ['Brest', 'Plymouth', 'Saint-Malo', 'Cork', 'Bilbao', 'Porto', 'Vigo', 'Lorient']

/** \`rows\` rows, each with \`work\` rounds of arithmetic over its numbers */
export const rowsOf = (rows = 0, work = 0) => {
  const list = []
  for (let i = 0; i < rows; i++) {
    let hash = i + 1
    for (let round = 0; round < work; round++) hash = Math.imul(hash ^ (hash >>> 15), 2246822519) + round
    const tonnage = 800 + ((hash >>> 0) % 52000)
    list.push({
      id: i + 1,
      name: 'Vessel ' + String(i + 1).padStart(4, '0'),
      port: PORTS[(hash >>> 3) % PORTS.length],
      tonnage: tonnage.toFixed(0).replace(/\\B(?=(\\d{3})+(?!\\d))/g, ' '),
      draught: ((hash >>> 5) % 140 / 10 + 2).toFixed(1) + ' m',
      check: ((hash >>> 0) % 0xffffff).toString(16).padStart(6, '0'),
    })
  }
  return list
}
`

/** The heavy apps (the heavy page): their sources, and the playground app whose `node_modules` they link */
const HEAVY: Record<(typeof HEAVY_APPS)[number], { modules: string; files: Record<string, string> }> = {
  ledger: {
    modules: 'tides',
    files: {
      'mariner.config.js': `// The bench's heavy Vue app (packages/mariner/bench): a table whose render costs what its props say
import vue from '@vitejs/plugin-vue'

export default { mariner: 'ledger', ssr: true, plugins: [vue()], shared: ['vue'] }
`,
      'navigator.js': `import { createVueNavigator } from 'mariner-fe/navigator/vue'
import Ledger from './Ledger.vue'

export const navigator = createVueNavigator(Ledger, { name: 'ledger' })
`,
      'rows.js': ROWS_CODE,
      'Ledger.vue': `<script setup>
import { computed } from 'vue'
import { rowsOf } from './rows.js'

const props = defineProps({ rows: { type: Number, default: 0 }, work: { type: Number, default: 0 } })
const list = computed(() => rowsOf(props.rows, props.work))
</script>

<template>
  <section class="ledger">
    <h2 data-testid="ledger-status">Ledger: {{ list.length }} vessels</h2>
    <table>
      <thead>
        <tr><th>#</th><th>Vessel</th><th>Port</th><th>Tonnage</th><th>Draught</th><th>Check</th></tr>
      </thead>
      <tbody>
        <tr v-for="row in list" :key="row.id" :class="row.id % 2 ? 'odd' : 'even'">
          <td>{{ row.id }}</td><td>{{ row.name }}</td><td>{{ row.port }}</td>
          <td class="number">{{ row.tonnage }}</td><td class="number">{{ row.draught }}</td><td><code>{{ row.check }}</code></td>
        </tr>
      </tbody>
    </table>
  </section>
</template>

<style scoped>
.ledger .number { text-align: right; }
</style>
`,
    },
  },
  roster: {
    modules: 'logbook',
    files: {
      'mariner.config.js': `// The bench's heavy React app (packages/mariner/bench): a table whose render costs what its props say
import react from '@vitejs/plugin-react'

export default { mariner: 'roster', ssr: true, plugins: [react()], shared: ['react', 'react-dom'] }
`,
      'navigator.js': `import { createReactNavigator } from 'mariner-fe/navigator/react'
import { Roster } from './Roster.jsx'

export const navigator = createReactNavigator(Roster, { name: 'roster', root: { identifierPrefix: 'roster-' } })
`,
      'rows.js': ROWS_CODE,
      'Roster.jsx': `import { useMemo } from 'react'
import { rowsOf } from './rows.js'

const Row = ({ row }) => (
  <tr className={row.id % 2 ? 'odd' : 'even'}>
    <td>{row.id}</td>
    <td>{row.name}</td>
    <td>{row.port}</td>
    <td className="number">{row.tonnage}</td>
    <td className="number">{row.draught}</td>
    <td>
      <code>{row.check}</code>
    </td>
  </tr>
)

export const Roster = ({ rows = 0, work = 0 }) => {
  const list = useMemo(() => rowsOf(rows, work), [rows, work])
  return (
    <section className="roster">
      <h2 data-testid="roster-status">Roster: {list.length} vessels</h2>
      <table>
        <thead>
          <tr>
            <th>#</th><th>Vessel</th><th>Port</th><th>Tonnage</th><th>Draught</th><th>Check</th>
          </tr>
        </thead>
        <tbody>
          {list.map((row) => (
            <Row key={row.id} row={row} />
          ))}
        </tbody>
      </table>
    </section>
  )
}
`,
    },
  },
}

/** Every app the bench builds */
export const BUILT_APPS = [...APPS, SLOW_APP, ...HEAVY_APPS]

/** What the build depends on: the built CLI's files and the apps' sources (a change builds again) */
const stampOf = () => {
  const hash = createHash('sha256')
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (SKIP.has(entry.name)) continue
      const file = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(file)
      else if (entry.isFile()) {
        const stat = fs.statSync(file)
        hash.update(`${file}:${stat.size}:${stat.mtimeMs}\n`)
      }
    }
  }
  walk(path.join(PKG_DIR, 'dist'))
  for (const app of APPS) walk(path.join(REPO_ROOT, 'playground', app))
  hash.update(JSON.stringify(DRIFT))
  hash.update(JSON.stringify(HEAVY))
  return hash.digest('hex')
}

const STAMP = path.join(WORKSPACE, '.bench-stamp')

/** The workspace and its build, made again when the CLI or an app changed (or `clean`); returns whether it built */
export const prepareWorkspace = ({ clean = false, log = console.log } = {}) => {
  const stamp = stampOf()
  if (!clean && fs.existsSync(STAMP) && fs.readFileSync(STAMP, 'utf8') === stamp && fs.existsSync(DIST)) return false
  fs.rmSync(WORKSPACE, { recursive: true, force: true })
  fs.mkdirSync(path.join(WORKSPACE, 'node_modules'), { recursive: true })
  fs.writeFileSync(
    path.join(WORKSPACE, 'package.json'),
    '{ "name": "mariner-bench", "private": true, "type": "module" }\n',
  )
  fs.symlinkSync(PKG_DIR, path.join(WORKSPACE, 'node_modules/mariner-fe'), 'junction')
  for (const app of APPS) {
    copyDir(path.join(REPO_ROOT, 'playground', app), path.join(WORKSPACE, app))
    linkModules(app)
  }
  for (const [file, content] of Object.entries(DRIFT)) {
    fs.mkdirSync(path.join(WORKSPACE, SLOW_APP), { recursive: true })
    fs.writeFileSync(path.join(WORKSPACE, SLOW_APP, file), content)
  }
  for (const [app, { modules, files }] of Object.entries(HEAVY)) {
    for (const [file, content] of Object.entries(files)) {
      fs.mkdirSync(path.join(WORKSPACE, app), { recursive: true })
      fs.writeFileSync(path.join(WORKSPACE, app, file), content)
    }
    linkModules(app, modules)
  }
  log(`  building ${BUILT_APPS.join(', ')} into ${path.join(DIST, ROOT_BASE)}`)
  const started = performance.now()
  const built = spawnSync(
    process.execPath,
    [CLI, 'build', '-n', BUILT_APPS.join(','), '--rootBase', ROOT_BASE, '--release', 'bench'],
    { cwd: WORKSPACE, encoding: 'utf8', env: { ...process.env, CI: '1', NO_COLOR: '1', NODE_ENV: undefined } },
  )
  if (built.status !== 0) throw new Error(`sail build failed:\n${built.stdout}\n${built.stderr}`)
  // An app the build skipped (a warning, exit 0) is no app to measure
  const missing = BUILT_APPS.filter((app) => !fs.existsSync(path.join(DIST, ROOT_BASE, app, 'mariner-manifest.json')))
  if (missing.length) throw new Error(`sail build left out ${missing.join(', ')}:\n${built.stdout}\n${built.stderr}`)
  log(`  built in ${((performance.now() - started) / 1000).toFixed(1)} s`)
  fs.writeFileSync(STAMP, stamp)
  return true
}

/** An app's manifest in the bench build */
export const manifestOf = (app: string) =>
  JSON.parse(fs.readFileSync(path.join(DIST, ROOT_BASE, app, 'mariner-manifest.json'), 'utf8')) as {
    entry: string
    ssr?: { server: string; css?: string[] }
  }

/** What a copy changes of a manifest: its `ssr` */
type ManifestJson = { ssr?: Record<string, unknown> }

/** A JSON file of the copy changed by `change` (which returns whether it changed it) */
const rewriteJson = <T>(file: string, change: (value: T) => boolean) => {
  const value = JSON.parse(fs.readFileSync(file, 'utf8')) as T
  if (change(value)) fs.writeFileSync(file, JSON.stringify(value, null, 2))
}

/**
 * A copy of the bench build (a new temp dir; the caller removes it) whose `ssr` apps keep their renders with `policy`
 * (the manifest's `ssr.cache`, as `ssr: { cache }` builds it): the render service reads an app's policy from the
 * manifest it renders (the live one, or its release record's), so the copy needs no build of its own
 */
export const keptCopy = (policy: { maxAge: number; vary?: { headers?: string[]; cookies?: string[] } }) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-bench-kept-'))
  fs.cpSync(DIST, dir, { recursive: true })
  const root = path.join(dir, ROOT_BASE)
  let kept = 0
  const keep = (manifest: ManifestJson | undefined) => {
    if (!manifest?.ssr) return false
    manifest.ssr.cache = policy
    kept++
    return true
  }
  for (const file of fs.readdirSync(root, { recursive: true, encoding: 'utf8' })) {
    const parts = file.split(path.sep)
    if (parts.length === 2 && parts[1] === 'mariner-manifest.json')
      rewriteJson<ManifestJson>(path.join(root, file), keep)
    if (parts.length === 4 && parts[0] === '_releases' && parts[1] !== '_shared' && parts[3] === 'release.json') {
      rewriteJson<{ manifest?: ManifestJson }>(path.join(root, file), (record) => keep(record.manifest))
    }
  }
  if (kept === 0) throw new Error('the bench build has no ssr app to keep the renders of')
  return dir
}
