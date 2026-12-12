import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import type { InputOptions, Plugin } from 'rolldown'
import { dts } from 'rolldown-plugin-dts'
import type { MarinerProject } from '../../setup'
import { isVueFile } from '../dev/sources'
import { findCommonRoot } from '../utils/common-root'
import {
  chooseEmitter,
  type EmitterChoice,
  type EmitterFacts,
  emitterFacts,
  sidecarConfig,
  takesNoCheck,
} from './emitter'
import type { DeclarationsEvent } from './generate-types'
import { type CompilerSfc, readVueComponent, vueSidecar } from './vue-props'

// The declarations of a navigator that can come from `.vue` files, or whose tsconfig has content mappers: the tool
// `chooseEmitter` picks from the app's install. Loaded on demand by `generateTypes` (its own chunk of the types
// worker), so a worker that generates plain TypeScript apps never loads it

/** Runs a Node script (a tool's bin) and resolves when it exits 0; else rejects with what it printed */
const runNode = (script: string, args: string[], cwd: string) =>
  new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()))
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()))
    child.on('error', reject)
    child.on('close', (code, signal) => {
      if (code === 0) return resolve()
      // Golar's banner says nothing about the failure
      const said = output
        .split('\n')
        .filter((line) => line.trim() && !line.startsWith('Using config from'))
        .join('\n')
      const how = signal ? `ended by ${signal}` : `exited with code ${code}`
      reject(new Error(`${path.basename(script)} ${how}${said ? `\n${said}` : ''}`))
    })
  })

/**
 * The command line of a Vue-aware declaration emit: the app's `golar tsc`, `vue-tsc`, or TypeScript 7.1+'s
 * `tsc --runExternalCode` (content mappers), each with the arguments `tsc` takes: declarations only, the
 * whole program (`--rootDir` the filesystem's root, so every file keeps its path under `outDir`), unchecked, with no
 * build information read or written: an incremental config's would skip what it noted as emitted before, and
 * overwrite the app's
 */
export const emitterCommand = (
  tool: 'golar' | 'vue-tsc' | 'content-mappers',
  facts: EmitterFacts,
  outDir: string,
): { script: string; args: string[] } => {
  const tsconfig = facts.tsconfig!
  const typescript = facts.typescript!
  const args = [
    '--noEmit',
    'false',
    '--declaration',
    '--emitDeclarationOnly',
    '--declarationMap',
    'false',
    '-p',
    tsconfig,
    '--outDir',
    outDir,
    '--rootDir',
    path.parse(tsconfig).root,
    '--composite',
    'false',
    '--incremental',
    'false',
    '--tsBuildInfoFile',
    'null',
    ...(takesNoCheck(typescript.version) ? ['--noCheck'] : []),
  ]
  if (tool === 'golar') return { script: facts.golar!.bin!, args: ['tsc', ...args] }
  if (tool === 'vue-tsc') return { script: facts.vueTsc!.bin!, args }
  return { script: typescript.bin!, args: ['--runExternalCode', ...args] }
}

/** Where `tsc` put a source file's declaration under `outDir` (`--rootDir` the filesystem's root) */
export const emittedDeclaration = (outDir: string, file: string) =>
  path.join(outDir, path.relative(path.parse(file).root, file)).replace(/\.([cm]?)tsx?$/, '.d.$1ts')

/**
 * In the emitted declarations, `./App.vue` is the component's: `App.vue.d.ts` (Golar, vue-tsc) or
 * `App.d.vue.ts` (TypeScript's arbitrary extensions, content mappers)
 */
const emittedVue = (): Plugin => ({
  name: 'mariner-vue-declarations',
  resolveId: {
    filter: { id: /\.vue$/ },
    handler(source, importer) {
      if (!importer || !source.startsWith('.')) return null
      const base = path.resolve(path.dirname(importer), source)
      return [`${base}.d.ts`, base.replace(/\.vue$/, '.d.vue.ts')].find((file) => existsSync(file)) ?? null
    },
  },
})

/**
 * The module format of the app's files (the nearest `package.json`'s `type`): the emit dir gets it too, as a
 * declaration's format follows the `package.json` above it (TypeScript 7.1 refuses a content mapper's output
 * whose format differs from its source's)
 */
const packageType = (from: string) => {
  let dir = from
  while (true) {
    const file = path.join(dir, 'package.json')
    if (existsSync(file)) {
      try {
        return (JSON.parse(readFileSync(file, 'utf8')) as { type?: string }).type === 'module' ? 'module' : 'commonjs'
      } catch {
        return 'commonjs'
      }
    }
    const parent = path.dirname(dir)
    if (parent === dir) return 'commonjs'
    dir = parent
  }
}

/** The nearest `node_modules` from a dir up: the packages a sidecar in a temp dir imports (vue, its prop types') */
const nearestNodeModules = (from: string) => {
  let dir = from
  while (true) {
    const modules = path.join(dir, 'node_modules')
    if (existsSync(modules)) return modules
    const parent = path.dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

/**
 * The compiler-sfc fallback: a TypeScript sidecar per component (`{tmp}/sidecars/…/App.vue.ts`, the
 * components' paths under one root mirrored), seen by TypeScript through `rootDirs` (the app's tsconfig
 * extended), so `./App.vue` resolves to it and its relative imports to the app's files. Returns the
 * tsconfig and the plugin that resolves the same for the bundle
 */
const writeSidecars = async (
  project: MarinerProject,
  entry: string,
  vueFiles: string[],
  facts: EmitterFacts,
  tmp: string,
) => {
  const sfc = createRequire(path.join(project.root, 'package.json'))('vue/compiler-sfc') as CompilerSfc
  const appRoot = await fs.realpath(project.root)
  const components = await Promise.all(vueFiles.map((file) => fs.realpath(file)))
  const base = findCommonRoot([appRoot, ...components.map((file) => path.dirname(file))])
  const side = path.join(tmp, 'sidecars')
  const sidecars = new Map<string, string>()
  for (const file of components) {
    const sidecar = path.join(side, `${path.relative(base, file)}.ts`)
    await fs.mkdir(path.dirname(sidecar), { recursive: true })
    const component = readVueComponent(sfc, await fs.readFile(file, 'utf8'), file)
    await fs.writeFile(sidecar, vueSidecar(component, path.relative(appRoot, file).split(path.sep).join('/')))
    sidecars.set(file, sidecar)
  }
  // The sidecars import what the components import (vue, the packages of their prop types): the app's packages
  const modules = nearestNodeModules(appRoot)
  if (modules) await fs.symlink(modules, path.join(side, 'node_modules'), 'junction')

  const tsconfig = path.join(tmp, 'tsconfig.json')
  await fs.writeFile(tsconfig, sidecarConfig(facts.tsconfig, await fs.realpath(entry), [base, side]))

  /** A sidecar's path back in the app (its relative imports are the app's) */
  const inApp = (file: string) => (file.startsWith(side + path.sep) ? path.join(base, path.relative(side, file)) : file)
  const plugin: Plugin = {
    name: 'mariner-vue-sidecars',
    resolveId: {
      filter: { id: /^\./ },
      async handler(source, importer) {
        if (!importer) return null
        if (isVueFile(source)) return sidecars.get(path.resolve(path.dirname(inApp(importer)), source)) ?? null
        if (importer.startsWith(side + path.sep)) return this.resolve(source, inApp(importer), { skipSelf: true })
        return null
      },
    },
  }
  return { tsconfig, plugin }
}

/** What `generateTypes` hands over: the app, its navigator, the `.vue` files it reaches, where to write */
export type VueDeclarationsOptions = {
  project: MarinerProject
  entry: string
  vueFiles: string[]
  outDir: string
  emit?: (event: DeclarationsEvent) => void
  /** `generateTypes`' bundling of one input into `{outDir}/index.d.ts`, the app's global augmentations kept */
  bundle: (input: string, cwd: string, outDir: string, plugins: InputOptions['plugins']) => Promise<void>
}

/**
 * The Vue-aware emit, run into a temp dir and bundled from there, or the compiler-sfc sidecars; with no Vue
 * tool at all, rolldown-plugin-dts with the app's TypeScript as for any app. `emit` gets the tool (and the
 * note of a fallback)
 */
export const vueDeclarations = async ({
  project,
  entry,
  vueFiles,
  outDir,
  emit,
  bundle,
}: VueDeclarationsOptions): Promise<EmitterChoice> => {
  const facts = emitterFacts(project.root, entry, vueFiles.length > 0)
  const choice = chooseEmitter(facts)
  emit?.({ type: 'declarations', tool: choice.tool, ...(choice.note && { note: choice.note }) })
  if (choice.tool === 'typescript') {
    const tsconfig = facts.tsconfig ?? undefined
    await bundle(entry, project.root, outDir, [dts({ dtsOnly: true, cwd: project.root, tsconfig })])
    return choice
  }

  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'mariner-types-')))
  try {
    if (choice.tool === 'compiler-sfc') {
      const { tsconfig, plugin } = await writeSidecars(project, entry, vueFiles, facts, tmp)
      await bundle(entry, project.root, outDir, [plugin, dts({ dtsOnly: true, cwd: project.root, tsconfig })])
    } else {
      // The whole program's declarations (.vue.d.ts included), then the navigator's bundled from them: no
      // TypeScript runs in the bundle (`oxc` is never asked: every input is a declaration)
      const emitted = path.join(tmp, 'emitted')
      await fs.mkdir(emitted)
      await fs.writeFile(path.join(emitted, 'package.json'), JSON.stringify({ type: packageType(project.root) }))
      const { script, args } = emitterCommand(choice.tool, facts, emitted)
      await runNode(script, args, project.root)
      const declaration = emittedDeclaration(emitted, await fs.realpath(entry))
      if (!existsSync(declaration)) {
        throw new Error(`${choice.tool} wrote no declarations for ${project.navigator}: is it in ${facts.tsconfig}?`)
      }
      await bundle(declaration, project.root, outDir, [
        emittedVue(),
        dts({ dtsOnly: true, cwd: project.root, generator: 'oxc' }),
      ])
    }
  } finally {
    await fs.rm(tmp, { recursive: true, force: true })
  }
  return choice
}
