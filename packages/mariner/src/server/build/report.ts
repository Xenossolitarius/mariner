import fsp from 'node:fs/promises'
import path from 'node:path'
import { promisify, stripVTControlCharacters } from 'node:util'
import { gzip } from 'node:zlib'
import { FILES } from '../../constants'
import { getJSON } from '../../utils/json'
import type { ImportMapResult } from '../import-map/import-map'
import type { LinkResult } from '../link/link'
import { outsideBaseText } from '../link/outside-base'
import { rangeMismatchMessage } from '../shared/ranges'
import type { AppBuildReport, BuildReport, BuildWarning } from './events'
import { type AppManifest, serverOnlyFiles } from './manifest'

const gzipAsync = promisify(gzip)

/** Size of a file's content gzipped at level 9, as Vite reports it */
export const gzipSize = async (content: Buffer | string) => (await gzipAsync(content, { level: 9 })).length

export type AppOutputStats = Pick<AppBuildReport, 'entry' | 'files' | 'bytes' | 'cargo' | 'server'>

/**
 * A built app's entry module (size, gzip size), its files (entry, chunks, assets), its cargo mode and its server
 * module (`ssr`: file and size), from its `mariner-manifest.json`. No manifest (an app whose build wrote none): no
 * entry, no files.
 */
export const appOutputStats = async (appDir: string): Promise<AppOutputStats> => {
  const manifest = await getJSON<AppManifest>(path.join(appDir, FILES.manifest))
  if (!manifest?.entry) return { entry: null, files: 0, bytes: 0, cargo: null }

  const content = await fsp.readFile(path.join(appDir, manifest.entry))
  // The entry is in `files` when it is content-hashed (--import-map); by default it is navigator.js. Not the
  // declarations (`--types`) nor the server module (`ssr`): no page loads them
  const serverOnly = serverOnlyFiles(manifest)
  const files = [...new Set([manifest.entry, ...manifest.files])].filter(
    (file) => !file.endsWith('.d.ts') && !serverOnly.includes(file),
  )
  let bytes = 0
  for (const file of files) {
    bytes += await fsp.stat(path.join(appDir, file)).then(
      (stat) => stat.size,
      () => 0,
    )
  }
  const server = manifest.ssr?.server
  const serverBytes =
    server === undefined
      ? undefined
      : await fsp.stat(path.join(appDir, server)).then(
          (stat) => stat.size,
          () => undefined,
        )
  return {
    entry: { file: manifest.entry, bytes: content.length, gzip: await gzipSize(content) },
    files: files.length,
    bytes,
    cargo: manifest.cargo ?? null,
    ...(server !== undefined && serverBytes !== undefined && { server: { file: server, bytes: serverBytes } }),
  }
}

/** An error's message, without colors (Vite's and Rolldown's errors have them) */
export const errorMessage = (error: unknown) =>
  stripVTControlCharacters(error instanceof Error ? error.message : String(error)).trim()

/** A warning a Vite build logged, as a report keeps it: plain, without the blank lines Vite pads it with */
export const viteWarning = (message: string): BuildWarning => ({
  code: 'vite',
  message: stripVTControlCharacters(message).trim(),
})

/** A cargo that failed while an app was built: the app works, but `useCargo()` returns null */
export const cargoWarning = (ms: number, reason: string): BuildWarning => ({
  code: 'cargo',
  message: `cargo failed in ${ms} ms, useCargo() returns null: ${reason}`,
})

/** What the import map or the link step finds about a dist dir's apps */
type DistFindings = Pick<ImportMapResult, 'missingNavigators' | 'missingShared' | 'rangeMismatches'>

/**
 * What the import map (or the link step) found about the apps, by app: navigators and shared packages an
 * app imports that the dist dir does not have, and shared versions an app's declared range does not accept
 */
export const importMapAppWarnings = (result: DistFindings): { app: string; warning: BuildWarning }[] => [
  ...Object.entries(result.missingNavigators).flatMap(([navigator, importers]) =>
    importers.map((app) => ({
      app,
      warning: {
        code: 'missing-navigator' as const,
        message: `imports navigator:${navigator}, which is not in the dist dir (build it too)`,
      },
    })),
  ),
  ...Object.entries(result.missingShared).flatMap(([key, importers]) =>
    importers.map((app) => ({
      app,
      warning: {
        code: 'missing-shared' as const,
        message: `loads the shared ${key}, which is not in the shared dir`,
      },
    })),
  ),
  ...result.rangeMismatches.map((mismatch) => ({
    app: mismatch.app,
    warning: { code: 'shared-range' as const, message: rangeMismatchMessage(mismatch) },
  })),
]

/** The counts of a report: apps built and failed, every warning (the apps' and the build's), errors */
export const reportTotals = (
  apps: AppBuildReport[],
  warnings: BuildWarning[],
  stepErrors: number,
): BuildReport['totals'] => {
  const failed = apps.filter((app) => app.status === 'failed').length
  return {
    apps: apps.length,
    built: apps.length - failed,
    failed,
    warnings: warnings.length + apps.reduce((sum, app) => sum + app.warnings.length, 0),
    errors: failed + stepErrors,
  }
}

/** The files a manifest lists that the dist dir does not have, by the app or package whose manifest lists them */
export const missingFileWarnings = (result: Pick<LinkResult, 'missingFileOwners'>) =>
  Object.entries(result.missingFileOwners).flatMap(([file, owners]) =>
    owners.map((owner) => ({
      app: owner,
      warning: {
        code: 'missing-file' as const,
        message: `its manifest lists ${file}, which is not in the dist dir (build ${owner} again)`,
      },
    })),
  )

/**
 * What the link step found, by app or shared package: the import map's findings (missing navigators and
 * shared modules, range mismatches), imports outside the dir's base, files a manifest lists that the dir
 * lacks, shared packages that import each other (those imports keep a pointer)
 */
export const linkAppWarnings = (result: LinkResult): { app: string; warning: BuildWarning }[] => [
  ...importMapAppWarnings(result),
  ...Object.entries(result.outsideBase).flatMap(([url, importers]) =>
    importers.map((app) => ({
      app,
      warning: { code: 'missing-shared' as const, message: outsideBaseText(url, result.base) },
    })),
  ),
  ...missingFileWarnings(result),
  ...result.cycles.flatMap((cycle) =>
    cycle.map((unit) => ({
      app: unit,
      warning: {
        code: 'link-cycle' as const,
        message: `${cycle.length > 1 ? `imports ${cycle.filter((other) => other !== unit).join(', ')} in a cycle` : 'imports itself in a cycle'}: those imports keep the pointer URL`,
      },
    })),
  ),
]
