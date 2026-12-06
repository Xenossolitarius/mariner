import { describe, it, expect, beforeAll } from 'vitest'
import { execFileSync, execSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// Tests the unbuild output: file structure, sizes, exports, types, and CLI bundle.
// Rebuilds the package before running.

const pkgDir = path.resolve(__dirname, '../..')
const distDir = path.join(pkgDir, 'dist')

function fileSize(filePath: string): number {
  return fs.statSync(path.join(distDir, filePath)).size
}

function fileExists(filePath: string): boolean {
  return fs.existsSync(path.join(distDir, filePath))
}

function fileContent(filePath: string): string {
  return fs.readFileSync(path.join(distDir, filePath), 'utf-8')
}

function getDirSize(dirPath: string): number {
  let size = 0
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name)
    size += entry.isDirectory() ? getDirSize(full) : fs.statSync(full).size
  }
  return size
}

/** The files a dist module imports (relative specifiers only), statically or with import() */
function relativeImports(file: string): { static: string[]; dynamic: string[] } {
  const code = fileContent(file)
  const resolve = (specifier: string) =>
    path.relative(distDir, path.resolve(path.dirname(path.join(distDir, file)), specifier))
  return {
    static: [...code.matchAll(/^import\s[^;]*?from\s*["'](\.[^"']+)["']/gm)].map((match) => resolve(match[1])),
    dynamic: [...code.matchAll(/import\(\s*["'](\.[^"']+)["']\s*\)/g)].map((match) => resolve(match[1])),
  }
}

/** Every dist file a module loads at startup (its static imports, transitively), itself included */
function staticGraph(entry: string): string[] {
  const seen = new Set<string>()
  const visit = (file: string) => {
    if (seen.has(file)) return
    seen.add(file)
    for (const imported of relativeImports(file).static) visit(imported)
  }
  visit(entry)
  return [...seen]
}

/** The dist chunk whose code contains `marker` */
function chunkWith(marker: string): string {
  const chunks = fs.readdirSync(path.join(distDir, '_chunks')).filter((name) => name.endsWith('.mjs'))
  const found = chunks.find((name) => fileContent(`_chunks/${name}`).includes(marker))
  if (!found) throw new Error(`no chunk contains ${marker}`)
  return `_chunks/${found}`
}

function formatKB(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} KB`
}

beforeAll(() => {
  execSync('pnpm build', { cwd: pkgDir, stdio: 'pipe', timeout: 30000 })
}, 30000)

describe('package build — file structure', () => {
  it('produces all expected library entry files', () => {
    expect(fileExists('index.mjs')).toBe(true)
    expect(fileExists('index.d.mts')).toBe(true)
    expect(fileExists('index.d.mts')).toBe(true)
  })

  it('produces navigator entry files', () => {
    expect(fileExists('navigator/index.mjs')).toBe(true)
    expect(fileExists('navigator/index.d.mts')).toBe(true)
    expect(fileExists('navigator/index.d.mts')).toBe(true)
  })

  it('produces plugins entry files', () => {
    expect(fileExists('server/plugins/index.mjs')).toBe(true)
    expect(fileExists('server/plugins/index.d.mts')).toBe(true)
    expect(fileExists('server/plugins/index.d.mts')).toBe(true)
  })

  it('produces CLI bundle', () => {
    expect(fileExists('cli/index.mjs')).toBe(true)
  })

  it('produces worker files without types', () => {
    expect(fileExists('server/build/worker.mjs')).toBe(true)
    expect(fileExists('server/generate-types/worker.mjs')).toBe(true)

    // Workers should NOT have declaration files
    expect(fileExists('server/build/worker.d.ts')).toBe(false)
    expect(fileExists('server/build/worker.d.mts')).toBe(false)
    expect(fileExists('server/generate-types/worker.d.ts')).toBe(false)
    expect(fileExists('server/generate-types/worker.d.mts')).toBe(false)
  })

  it('CLI bundle has no declaration files', () => {
    expect(fileExists('cli/index.d.mts')).toBe(false)
    expect(fileExists('cli/index.d.mts')).toBe(false)
  })

  it('bin/index.mjs exists', () => {
    expect(fs.existsSync(path.join(pkgDir, 'bin/index.mjs'))).toBe(true)
  })
})

describe('package build — bundle sizes', () => {
  it('library dist size under 100 KB (excludes CLI and workers)', () => {
    const libSize =
      fileSize('index.mjs') +
      fileSize('index.d.mts') +
      fileSize('navigator/index.mjs') +
      fileSize('navigator/index.d.mts') +
      fileSize('server/plugins/index.mjs') +
      fileSize('server/plugins/index.d.mts')
    const total = getDirSize(distDir)
    console.log(`    📦 Library entries: ${formatKB(libSize)}`)
    console.log(`    📦 Total dist (with CLI + workers): ${formatKB(total)}`)
    expect(libSize).toBeLessThan(100 * 1024)
  })

  it('library entries are small (externalized deps)', () => {
    const indexSize = fileSize('index.mjs')
    const navSize = fileSize('navigator/index.mjs')
    const pluginsSize = fileSize('server/plugins/index.mjs')

    console.log(`    📄 index.mjs: ${formatKB(indexSize)}`)
    console.log(`    📄 navigator/index.mjs: ${formatKB(navSize)}`)
    console.log(`    📄 plugins/index.mjs: ${formatKB(pluginsSize)}`)

    expect(indexSize, 'index.mjs').toBeLessThan(10 * 1024)
    expect(navSize, 'navigator should be tiny').toBeLessThan(2 * 1024)
    expect(pluginsSize, 'plugins').toBeLessThan(10 * 1024)
  })

  it('CLI bundle is self-contained but reasonable', () => {
    const size = fileSize('cli/index.mjs')
    console.log(`    📄 cli/index.mjs: ${formatKB(size)}`)
    // First-party code only: bundled libraries go to _chunks/libs/. ~136 KB with the dev, build and
    // serve servers, shared dependencies, the import map, the CLI's prompts and guided flow, and the
    // dev console (labeled logs, shortcuts, restart, the dev index page). The build and generate task
    // lists and shell completion are chunks of their own (see below)
    expect(size).toBeLessThan(160 * 1024)
    expect(size).toBeGreaterThan(10 * 1024) // should have real code
  })

  it("the CLI's own code loaded at startup stays small; the progress printers, completion, create and doctor load on demand", () => {
    const graph = staticGraph('cli/index.mjs')
    const firstParty = graph.filter((file) => !file.startsWith('_chunks/libs/'))
    const size = firstParty.reduce((sum, file) => sum + fileSize(file), 0)
    console.log(`    📄 CLI first-party code at startup: ${formatKB(size)} (${firstParty.join(', ')})`)
    // ~160 KB: cli/index.mjs, plus the UI and messages Rolldown puts in a chunk it shares with the lazy ones
    expect(size).toBeLessThan(180 * 1024)

    const lazy = {
      'build task list': chunkWith('createBuildPrinter'),
      'generate task list': chunkWith('createGeneratePrinter'),
      'shell completion': chunkWith('completionTree'),
      'sail create': chunkWith('readCreateContext'),
      'sail doctor': chunkWith('readDoctorWorkspace'),
    }
    const { dynamic } = relativeImports('cli/index.mjs')
    for (const [what, chunk] of Object.entries(lazy)) {
      expect(graph, what).not.toContain(chunk)
      expect(dynamic, what).toContain(chunk)
    }
    // @bomb.sh/tab is bundled, and only the completion chunk loads it
    const tab = staticGraph(lazy['shell completion']).filter((file) => file.startsWith('_chunks/libs/@bomb.sh/'))
    expect(tab.length).toBeGreaterThan(0)
    for (const file of tab) expect(graph).not.toContain(file)
  })

  it('workers are small', () => {
    const buildWorker = fileSize('server/build/worker.mjs')
    const typesWorker = fileSize('server/generate-types/worker.mjs')

    console.log(`    📄 build/worker.mjs: ${formatKB(buildWorker)}`)
    console.log(`    📄 generate-types/worker.mjs: ${formatKB(typesWorker)}`)

    // The build worker holds the build plugins: navigators, cargo, assets, output hashing and shared
    // dependency resolution (~22 KB)
    expect(buildWorker).toBeLessThan(30 * 1024)
    expect(typesWorker).toBeLessThan(10 * 1024)
  })
})

describe('package build — library exports', () => {
  it('index.mjs exports config helpers and setup functions', () => {
    const code = fileContent('index.mjs')
    expect(code).toContain('defineMarinerConfig')
    expect(code).toContain('getMarinerSetup')
  })

  it('navigator/index.mjs exports framework adapters', () => {
    const code = fileContent('navigator/index.mjs')
    expect(code).toContain('createVueNavigator')
    expect(code).toContain('createReactNavigator')
    expect(code).toContain('defineNavigator')
  })

  it('plugins/index.mjs exports Vite plugins', () => {
    const code = fileContent('server/plugins/index.mjs')
    expect(code).toContain('resolveVirtualNavigators')
    expect(code).toContain('buildAssetUrls')
  })

  it('CLI bundle exports run function', () => {
    const code = fileContent('cli/index.mjs')
    expect(code).toContain('export')
    expect(code).toContain('run')
  })
})

describe('package build — externals', () => {
  it('library entries externalize vite and defu', () => {
    const code = fileContent('index.mjs')
    expect(code).toMatch(/from ['"]vite['"]/)
    expect(code).toMatch(/from ['"]defu['"]/)
  })

  it('navigator entry externalizes vue and react', () => {
    // navigator has no runtime imports — just type references
    const code = fileContent('navigator/index.mjs')
    expect(code).not.toContain('createApp')
    expect(code).not.toContain('createElement')
  })

  it('CLI externalizes vite (peer dep)', () => {
    const code = fileContent('cli/index.mjs')
    expect(code).toMatch(/from ['"]vite['"]/)
  })

  it('CLI does NOT bundle removed deps (koa, connect)', () => {
    const code = fileContent('cli/index.mjs')
    expect(code).not.toContain("from 'koa'")
    expect(code).not.toContain("from 'connect'")
    expect(code).not.toContain("from 'koa-connect'")
    expect(code).not.toContain("from '@koa/cors'")
  })

  it('CLI bundles clack, and loads selfsigned only for --https (its X.509 libraries are most of the weight)', () => {
    const code = fileContent('cli/index.mjs')
    // Bundled, loaded at startup (from a chunk the lazy commands share: the prompts, the UI)
    expect(staticGraph('cli/index.mjs')).toContain('_chunks/libs/@clack/prompts.mjs')
    expect(code).not.toMatch(/from ['"]@clack\/prompts['"]/)
    expect(code).toMatch(/import\(['"]\.\.\/_chunks\/libs\/selfsigned\.mjs['"]\)/)
    expect(code).not.toMatch(/from ['"][^'"]*selfsigned[^'"]*['"]/)
  })

  it('CLI no longer bundles chalk, boxen, ora, inquirer or node-forge', () => {
    const libs = fs.readdirSync(path.join(distDir, '_chunks/libs'))
    for (const name of ['chalk', 'boxen', 'ora', 'inquirer', '@inquirer', 'node-forge']) {
      expect(
        libs.some((lib) => lib === name || lib.startsWith(`${name}.`)),
        name,
      ).toBe(false)
    }
    const licenses = fileContent('THIRD-PARTY-LICENSES.md')
    expect(licenses).not.toMatch(/^## (chalk|boxen|ora|inquirer|@inquirer\/|node-forge)/m)
  })

  it('CLI uses node:http and node:https (not http2)', () => {
    const code = fileContent('cli/index.mjs')
    expect(code).toMatch(/from ['"]node:http['"]/)
    expect(code).toMatch(/from ['"]node:https['"]/)
    expect(code).not.toMatch(/from ['"]node:http2['"]/)
  })
})

describe('package build — CLI runs from dist', () => {
  it('has no "#" subpath imports left (mariner-fe defines no imports map to resolve them)', () => {
    const offenders: string[] = []
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(full)
        else if (entry.name.endsWith('.mjs') && /(?:from|import)\s*\(?\s*["']#/.test(fs.readFileSync(full, 'utf-8')))
          offenders.push(path.relative(distDir, full))
      }
    }
    walk(distDir)
    expect(offenders).toEqual([])
  })

  it('bin/index.mjs starts and prints help under the sail name', () => {
    const out = execFileSync(process.execPath, [path.join(pkgDir, 'bin/index.mjs'), '--help'], {
      encoding: 'utf-8',
      timeout: 20000,
    })
    expect(out).toContain('Usage: sail ')
    expect(out).toContain('generate')
  })

  it('help is colorless without a terminal, and shows examples and the environment variables', () => {
    const out = execFileSync(process.execPath, [path.join(pkgDir, 'bin/index.mjs'), 'dev', '--help'], {
      encoding: 'utf-8',
      timeout: 20000,
      env: { ...process.env, FORCE_COLOR: undefined, NO_COLOR: '1' },
    })
    expect(out).toContain('Usage: sail dev ')
    expect(out).toContain('Examples:')
    expect(out).toContain('env: SAIL_PORT')
    expect(out).not.toContain('\x1b[')
  })

  const fails = (args: string[], cwd = pkgDir) => {
    try {
      execFileSync(process.execPath, [path.join(pkgDir, 'bin/index.mjs'), ...args], {
        cwd,
        encoding: 'utf-8',
        timeout: 60000,
        stdio: 'pipe',
        env: { ...process.env, NO_COLOR: '1' },
      })
    } catch (error) {
      const { status, stdout, stderr } = error as { status: number; stdout: string; stderr: string }
      return { status, output: stdout + stderr }
    }
    throw new Error(`sail ${args.join(' ')} did not fail`)
  }

  it('an unknown command fails with a suggestion', () => {
    const { status, output } = fails(['biuld'])
    expect(status).toBe(1)
    expect(output).toContain("unknown command 'biuld'")
    expect(output).toContain('(Did you mean build?)')
  })

  it('without a terminal, an unknown app fails naming the closest one and the flag, never prompting', () => {
    const { status, output } = fails(['dev', '-n', 'ap1,app2'], path.resolve(pkgDir, '../..'))
    expect(status).toBe(1)
    expect(output).toContain('Error: No app "ap1", did you mean app1?')
    expect(output).toContain('sail dev --navigator <app1,app2>')
  }, 60000)

  it('bin/index.mjs --version prints the package.json version (read at runtime, the release stamps it after build)', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf-8'))
    const out = execFileSync(process.execPath, [path.join(pkgDir, 'bin/index.mjs'), '--version'], {
      encoding: 'utf-8',
      timeout: 20000,
    })
    expect(out.trim().split('\n').at(-1)).toBe(pkg.version)
    const quotedVersion = new RegExp(`["']${pkg.version.replaceAll('.', '\\.')}["']`)
    expect(fileContent('cli/index.mjs')).not.toMatch(quotedVersion)
  })
})

describe('package build — shell completion and --json', () => {
  const sail = (args: string[], cwd = pkgDir) =>
    spawnSync(process.execPath, [path.join(pkgDir, 'bin/index.mjs'), ...args], {
      cwd,
      encoding: 'utf-8',
      timeout: 60000,
      env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: undefined },
    })

  it('sail completion zsh prints the script and nothing else (no logo, no frame)', () => {
    const { status, stdout, stderr } = sail(['completion', 'zsh'])
    expect(status).toBe(0)
    expect(stdout.startsWith('#compdef sail\n')).toBe(true)
    expect(stdout).toContain('sail complete --')
    expect(stdout).not.toContain('Safe voyage')
    expect(stdout).not.toContain('Working in')
    expect(stderr).toBe('')
  })

  it("the scripts' sail complete answers with the workspace's apps, without loading a config", () => {
    const { status, stdout, stderr } = sail(['complete', '--', 'dev', '-n', 'app1,'], path.resolve(pkgDir, '../..'))
    expect(status).toBe(0)
    expect(stderr).toBe('')
    const lines = stdout.trim().split('\n')
    expect(lines.at(-1)).toMatch(/^:\d+$/)
    expect(lines).toContain('app1,app2\tplayground/app2')
    expect(lines.some((line) => line.startsWith('app1,app1'))).toBe(false)
  })

  it('sail build --json prints one JSON report on stdout, the progress on stderr', () => {
    const workspace = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'mariner-json-')))
    try {
      fs.writeFileSync(path.join(workspace, 'package.json'), JSON.stringify({ name: 'solo', type: 'module' }))
      fs.writeFileSync(
        path.join(workspace, 'mariner.config.js'),
        "export default { mariner: 'solo', build: { rolldownOptions: { preserveEntrySignatures: 'exports-only' } } }\n",
      )
      fs.writeFileSync(path.join(workspace, 'navigator.js'), "export const hello = 'world'\n")

      const { status, stdout, stderr } = sail(['build', '--all', '--json'], workspace)

      expect(status, stderr).toBe(0)
      const report = JSON.parse(stdout)
      expect(report).toMatchObject({
        version: 1,
        ok: true,
        outDir: 'dist',
        apps: [{ name: 'solo', status: 'built', warnings: [] }],
        links: 'pinned',
        link: { status: 'linked', mode: 'pinned', apps: 1 },
        importMap: null,
        totals: { apps: 1, built: 1, failed: 0, errors: 0 },
      })
      expect(report.apps[0].entry.bytes).toBeGreaterThan(0)
      expect(stderr).toContain('Building 1 app on 1 thread')
      expect(stderr).toContain('built   solo')
    } finally {
      fs.rmSync(workspace, { recursive: true, force: true })
    }
  }, 60000)
})

describe('package build — sail create and sail doctor', () => {
  const sail = (args: string[], cwd: string) =>
    spawnSync(process.execPath, [path.join(pkgDir, 'bin/index.mjs'), ...args], {
      cwd,
      encoding: 'utf-8',
      timeout: 60000,
      env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: undefined, CI: '1' },
    })

  it('sail create writes an app from its flags without a terminal, and fails naming a missing one', () => {
    const workspace = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'mariner-create-cli-')))
    try {
      const missing = sail(['create', 'widget'], workspace)
      expect(missing.status).toBe(1)
      expect(missing.stderr).toContain('Pick a framework')
      expect(missing.stderr).toContain('--framework vue|react|vanilla')
      expect(fs.readdirSync(workspace)).toEqual([])

      const { status, stdout, stderr } = sail(
        ['create', 'widget', '--framework', 'vanilla', '--js', '--new-fleet', 'widgets', '--cargo'],
        workspace,
      )

      expect(status, stderr).toBe(0)
      expect(stdout).toContain('Created widget (Vanilla · JavaScript): package.json, mariner.config.js, navigator.js')
      expect(stdout).toContain('fleet.config.json: new isolated fleet widgets with widget')
      expect(fs.readdirSync(path.join(workspace, 'widget')).sort()).toEqual([
        'cargo.js',
        'mariner.config.js',
        'navigator.js',
        'package.json',
        'src',
      ])
      expect(JSON.parse(fs.readFileSync(path.join(workspace, 'fleet.config.json'), 'utf-8'))).toEqual({
        widgets: { apps: ['widget'], mode: 'isolated' },
      })
      // Outside the monorepo, mariner-fe is the running version
      const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf-8'))
      const created = JSON.parse(fs.readFileSync(path.join(workspace, 'widget', 'package.json'), 'utf-8'))
      expect(created.devDependencies['mariner-fe']).toBe(`^${pkg.version}`)

      // Never over an existing app
      const again = sail(['create', 'widget', '--framework', 'vue'], workspace)
      expect(again.status).toBe(1)
      expect(again.stderr).toContain('There is an app named widget already')
    } finally {
      fs.rmSync(workspace, { recursive: true, force: true })
    }
  }, 60000)

  it('sail doctor --json prints one JSON report on stdout, the checklist on stderr, exit 1 on a failed check', () => {
    const workspace = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'mariner-doctor-cli-')))
    try {
      fs.writeFileSync(path.join(workspace, 'package.json'), JSON.stringify({ name: 'solo', type: 'module' }))
      // A plain config: its build would drop the navigator's exports
      fs.writeFileSync(path.join(workspace, 'mariner.config.js'), "export default { mariner: 'solo' }\n")
      fs.writeFileSync(path.join(workspace, 'navigator.js'), "export const hello = 'world'\n")

      const { status, stdout, stderr } = sail(['doctor', '--json', '--port', '45123'], workspace)

      expect(status, stderr).toBe(1)
      const report = JSON.parse(stdout)
      expect(report).toMatchObject({ version: 1, ok: false, cwd: workspace })
      expect(report.checks.find((check: { id: string }) => check.id === 'define-config')).toMatchObject({
        status: 'fail',
        details: ['solo: ./mariner.config.js'],
      })
      expect(stderr).toContain('Workspace')
      expect(stderr).toMatch(/\d+ problems?/)

      // Plain output without --json, on stdout
      const plain = sail(['doctor', '--port', '45123'], workspace)
      expect(plain.status).toBe(1)
      expect(plain.stdout).toContain('  fail  mariner.config without defineMarinerConfig()')
    } finally {
      fs.rmSync(workspace, { recursive: true, force: true })
    }
  }, 60000)
})

describe('package build — type declarations', () => {
  it('index.d.mts exports MarinerUserConfig type', () => {
    const dts = fileContent('index.d.mts')
    expect(dts).toContain('MarinerUserConfig')
    expect(dts).toContain('defineMarinerConfig')
  })

  it("index.d.mts exports the types of sail build's --json report", () => {
    const dts = fileContent('index.d.mts')
    for (const name of ['BuildReport', 'AppBuildReport', 'BuildWarning', 'SharedBuildReport', 'ImportMapReport']) {
      expect(dts, name).toMatch(new RegExp(`\\b${name}\\b`))
    }
  })

  it('navigator types export Navigator type and adapters', () => {
    const dts = fileContent('navigator/index.d.mts')
    expect(dts).toContain('Navigator')
    expect(dts).toContain('createVueNavigator')
    expect(dts).toContain('createReactNavigator')
  })

  it('plugins types export plugin functions', () => {
    const dts = fileContent('server/plugins/index.d.mts')
    expect(dts).toContain('resolveVirtualNavigators')
    expect(dts).toContain('buildAssetUrls')
  })

  it('.d.mts declaration files exist for all entries', () => {
    expect(fileExists('index.d.mts')).toBe(true)
    expect(fileExists('navigator/index.d.mts')).toBe(true)
    expect(fileExists('server/plugins/index.d.mts')).toBe(true)
  })
})

describe('package build — package.json consistency', () => {
  it('every exports entry points to existing files', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf-8'))
    const exports = pkg.exports

    for (const [key, value] of Object.entries(exports)) {
      if (key === './package.json') continue
      const entry = value as Record<string, string>
      for (const [condition, filePath] of Object.entries(entry)) {
        const fullPath = path.join(pkgDir, filePath)
        expect(fs.existsSync(fullPath), `exports["${key}"].${condition} → ${filePath} should exist`).toBe(true)
      }
    }
  })

  it('installs the CLI as sail and sail-cli', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf-8'))
    expect(Object.keys(pkg.bin).sort()).toEqual(['sail', 'sail-cli'])
  })

  it('bin entry points to existing file', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf-8'))
    for (const [name, binPath] of Object.entries(pkg.bin as Record<string, string>)) {
      const fullPath = path.join(pkgDir, binPath)
      expect(fs.existsSync(fullPath), `bin.${name} → ${binPath} should exist`).toBe(true)
    }
  })

  it('types field points to existing file', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf-8'))
    expect(fs.existsSync(path.join(pkgDir, pkg.types))).toBe(true)
  })
})
