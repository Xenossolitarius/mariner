import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import type { InputOptions, Plugin } from 'rolldown'
import { dts } from 'rolldown-plugin-dts'
import type { MarinerProject } from '../../setup'
import { isSvelteFile } from '../dev/sources'
import { findCommonRoot } from '../utils/common-root'
import { type EmitterChoice, emitterFacts } from './emitter'
import type { DeclarationsEvent } from './generate-types'
import { readSvelteComponent, type SvelteCompiler, svelteSidecar } from './svelte-props'

// The declarations of a navigator that can come from `.svelte` files. Loaded on demand by `generateTypes` (its own
// chunk of the types worker), so a worker that generates other apps never loads it

/** The nearest `node_modules` from a dir up: the packages a sidecar in a temp dir imports (svelte, its prop types') */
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

/** What `generateTypes` hands over: the app, its navigator, the `.svelte` files it reaches, where to write */
export type SvelteDeclarationsOptions = {
  project: MarinerProject
  entry: string
  svelteFiles: string[]
  outDir: string
  emit?: (event: DeclarationsEvent) => void
  /** `generateTypes`' bundling of one input into `{outDir}/index.d.ts`, the app's global augmentations kept */
  bundle: (input: string, cwd: string, outDir: string, plugins: InputOptions['plugins']) => Promise<void>
}

/**
 * A TypeScript sidecar per component (`{tmp}/sidecars/…/App.svelte.ts`, the components' paths under one root
 * mirrored), seen by TypeScript through `rootDirs` (the app's tsconfig extended), so `./App.svelte` resolves to it
 * and its relative imports to the app's files; with the app's `svelte/compiler`. Without one, Svelte's own
 * `*.svelte` module declaration types the components (any props), as TypeScript alone would. `emit` gets the tool
 * (and the note of that fallback)
 */
export const svelteDeclarations = async ({
  project,
  entry,
  svelteFiles,
  outDir,
  emit,
  bundle,
}: SvelteDeclarationsOptions): Promise<EmitterChoice> => {
  let compiler: SvelteCompiler
  try {
    compiler = createRequire(path.join(project.root, 'package.json'))('svelte/compiler') as SvelteCompiler
  } catch {
    const choice: EmitterChoice = {
      tool: 'typescript',
      note: '.svelte files typed by their module declaration (any props): svelte is not installed for the app',
    }
    emit?.({ type: 'declarations', ...choice })
    await bundle(entry, project.root, outDir, [dts({ dtsOnly: true, cwd: project.root })])
    return choice
  }
  const choice: EmitterChoice = { tool: 'svelte-compiler' }
  emit?.({ type: 'declarations', tool: choice.tool })

  const facts = emitterFacts(project.root, false)
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'mariner-types-')))
  try {
    const appRoot = await fs.realpath(project.root)
    const components = await Promise.all(svelteFiles.map((file) => fs.realpath(file)))
    const base = findCommonRoot([appRoot, ...components.map((file) => path.dirname(file))])
    const side = path.join(tmp, 'sidecars')
    const sidecars = new Map<string, string>()
    for (const file of components) {
      const sidecar = path.join(side, `${path.relative(base, file)}.ts`)
      await fs.mkdir(path.dirname(sidecar), { recursive: true })
      const component = readSvelteComponent(compiler, await fs.readFile(file, 'utf8'), file)
      await fs.writeFile(sidecar, svelteSidecar(component, path.relative(appRoot, file).split(path.sep).join('/')))
      sidecars.set(file, sidecar)
    }
    // The sidecars import what the components import (svelte, the packages of their prop types), and the tsconfig's
    // `types` (`['svelte']`) resolve from its dir: the app's packages, above both
    const modules = nearestNodeModules(appRoot)
    if (modules) await fs.symlink(modules, path.join(tmp, 'node_modules'), 'junction')

    const tsconfig = path.join(tmp, 'tsconfig.json')
    const compilerOptions = facts.tsconfig
      ? { rootDirs: [base, side] }
      : {
          rootDirs: [base, side],
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'Bundler',
          strict: true,
          skipLibCheck: true,
        }
    await fs.writeFile(
      tsconfig,
      JSON.stringify({
        ...(facts.tsconfig ? { extends: facts.tsconfig } : { files: [await fs.realpath(entry)] }),
        compilerOptions,
      }),
    )

    /** A sidecar's path back in the app (its relative imports are the app's) */
    const inApp = (file: string) =>
      file.startsWith(side + path.sep) ? path.join(base, path.relative(side, file)) : file
    const plugin: Plugin = {
      name: 'mariner-svelte-sidecars',
      resolveId: {
        filter: { id: /^\./ },
        async handler(source, importer) {
          if (!importer) return null
          if (isSvelteFile(source)) return sidecars.get(path.resolve(path.dirname(inApp(importer)), source)) ?? null
          if (importer.startsWith(side + path.sep)) return this.resolve(source, inApp(importer), { skipSelf: true })
          return null
        },
      },
    }
    await bundle(entry, project.root, outDir, [plugin, dts({ dtsOnly: true, cwd: project.root, tsconfig })])
  } finally {
    await fs.rm(tmp, { recursive: true, force: true })
  }
  return choice
}
