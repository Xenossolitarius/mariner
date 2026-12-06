import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { FILES } from '../../constants'
import type { MarinerProject } from '../../setup'
import { readJsonSync } from '../../utils/json'
import type { BuildServerOptions } from '../options'
import { contentTag } from '../utils/sha256'
import type { BuildWarning, TypesReport } from './events'
import type { AppManifest, AppTypes } from './manifest'

// `sail build --types`: each TypeScript app's declarations next to its code, and the other apps' as its
// build saw them, for `sail check --types`. Loaded on demand (`build.ts`): only builds with `--types` run it

/** `navigator-[hash].d.ts`: an app's declarations, named by their content so each release keeps its own */
export const declarationsFile = (text: string) => `${FILES.navigator}-${contentTag(text)}.d.ts`

/** `imports-[hash].d.ts`: the declarations of the apps an app imports, as its build saw them */
export const againstFile = (text: string) => `imports-${contentTag(text)}.d.ts`

/**
 * What an app is built against: the `declare module 'navigator:{app}'` blocks (as `.mariner/mariner.d.ts`
 * has them) of the apps it imports that have declarations now; null when none has
 */
export const againstText = (
  imported: string[],
  declarations: ReadonlyMap<string, string>,
  block: (app: string, declarations: string) => string,
) => {
  const apps = [...new Set(imported)].filter((app) => declarations.has(app)).sort()
  if (apps.length === 0) return null
  return { apps, text: `${apps.map((app) => block(app, declarations.get(app)!)).join('\n')}\n` }
}

/**
 * Writes an app's declarations (and what it was built against) into its dir and names them in its manifest:
 * `types`, and their files in `files` (so releases record them, `sail link --prune` keeps them while a kept
 * release lists them, and `sail serve` sends them as immutable). Resolves with the manifest's `types`
 */
export const writeAppTypes = async (
  appDir: string,
  manifest: AppManifest,
  declarations: string,
  against: { apps: string[]; text: string } | null,
): Promise<AppTypes> => {
  const file = declarationsFile(declarations)
  await fs.writeFile(path.join(appDir, file), declarations)
  const types: AppTypes = { file }
  if (against) {
    const name = againstFile(against.text)
    await fs.writeFile(path.join(appDir, name), against.text)
    types.against = { file: name, apps: against.apps }
  }
  const typeFiles = [types.file, ...(types.against ? [types.against.file] : [])]
  const previous = manifest.types ? [manifest.types.file, manifest.types.against?.file] : []
  const files = manifest.files.filter((one) => !previous.includes(one) && !typeFiles.includes(one))
  const written: AppManifest = { ...manifest, files: [...files, ...typeFiles], types }
  await fs.writeFile(path.join(appDir, FILES.manifest), JSON.stringify(written, null, 2) + '\n')
  return types
}

/** Not a module: the build report's sizes leave declarations out */
export const isDeclarationFile = (file: string) => file.endsWith('.d.ts')

const errorLine = (error: string | undefined) => (error ?? '').split('\n').find((line) => line.trim()) ?? ''

/**
 * The step: type generation (the workers `sail generate` runs, into a temp dir, uncombined) for the
 * TypeScript apps built now and the TypeScript apps of the workspace they import, then each built app's
 * files and manifest. An app whose declarations fail gets a `types` warning and no `types`; the build goes on
 */
export const writeBuildTypes = async (
  options: BuildServerOptions,
  distRoot: string,
  built: string[],
): Promise<{ types: TypesReport; warnings: { app: string; warning: BuildWarning }[] }> => {
  const started = performance.now()
  const workspace = new Map<string, MarinerProject>()
  for (const project of [...(options.setup?.projects ?? []), ...options.projects]) {
    if (project.mariner && project.navigator) workspace.set(project.mariner, project)
  }
  const isTypeScript = (app: string) => {
    const project = workspace.get(app)
    return !!project && !project.isJs
  }
  const manifests = new Map<string, AppManifest>()
  for (const app of built.filter(isTypeScript)) {
    const manifest = readJsonSync<AppManifest>(path.join(distRoot, app, FILES.manifest))
    if (manifest?.name) manifests.set(app, manifest)
  }
  // What the built apps import from TypeScript apps of the workspace, built now or not: what they were built against
  const providers = [...manifests.values()]
    .flatMap((manifest) => Object.keys(manifest.imports ?? {}))
    .filter((app) => isTypeScript(app) && !manifests.has(app))
  const apps = [...new Set([...manifests.keys(), ...providers])].sort()
  const warnings: { app: string; warning: BuildWarning }[] = []
  if (apps.length === 0) {
    return {
      types: { status: 'written', apps: [], providers: [], ms: Math.round(performance.now() - started) },
      warnings,
    }
  }

  const typesDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mariner-build-types-'))
  try {
    const { createTypeGeneratorServer } = await import('../generate-types/generate-types')
    const { moduleBlock } = await import('../generate-types/combine')
    const generated = await createTypeGeneratorServer({
      setup: options.setup,
      projects: apps.map((app) => workspace.get(app)!),
      env: options.env,
      rootBase: options.rootBase,
      threads: options.threads,
      typesDir,
      // Its own events stay here: the build reports the outcome per app
      onEvent: () => {},
    })
    const declarations = new Map<string, string>()
    for (const app of generated.apps) {
      if (app.status !== 'generated') continue
      try {
        declarations.set(app.name, await fs.readFile(path.join(typesDir, app.name, 'index.d.ts'), 'utf8'))
      } catch {
        // Reported below, as an app without declarations
      }
    }
    const reports: TypesReport['apps'] = []
    for (const [app, manifest] of [...manifests].sort(([a], [b]) => a.localeCompare(b))) {
      const report = generated.apps.find((one) => one.name === app)
      const own = declarations.get(app)
      if (own === undefined) {
        const why = errorLine(report?.error) || 'no declarations were generated'
        warnings.push({
          app,
          warning: { code: 'types', message: `no declarations (sail check --types skips it): ${why}` },
        })
        continue
      }
      const against = againstText(Object.keys(manifest.imports ?? {}), declarations, moduleBlock)
      const types = await writeAppTypes(path.join(distRoot, app), manifest, own, against)
      reports.push({
        name: app,
        file: types.file,
        against: types.against?.apps ?? [],
        ...(report?.tool && report.tool !== 'typescript' && { tool: report.tool }),
      })
    }
    // A provider not built now whose declarations failed: its importers record nothing of it
    for (const app of providers) {
      if (declarations.has(app)) continue
      const report = generated.apps.find((one) => one.name === app)
      const why = errorLine(report?.error) || 'no declarations were generated'
      warnings.push({
        app,
        warning: { code: 'types', message: `no declarations, so the apps importing it record none of it: ${why}` },
      })
    }
    return {
      types: { status: 'written', apps: reports, providers, ms: Math.round(performance.now() - started) },
      warnings,
    }
  } catch (error) {
    return {
      types: {
        status: 'failed',
        apps: [],
        providers,
        ms: Math.round(performance.now() - started),
        error: error instanceof Error ? error.message : String(error),
      },
      warnings,
    }
  } finally {
    await fs.rm(typesDir, { recursive: true, force: true })
  }
}
