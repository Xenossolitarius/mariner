import fs from 'node:fs/promises'
import path from 'node:path'
import { FILES } from '../../constants'
import { compile } from '../../helm/pattern'
import type { MarinerProject } from '../../setup/setup'
import { readJsonSync } from '../../utils/json'
import type { AppManifest } from '../build/manifest'
import { scanApp, type ScanApp } from './plugin'
import { pageTableOf, routeParts } from './tables'
import type { HelmParamTypes, HelmRoute, HelmUsage, HelmValueType } from './types'

/** What each param of a route holds, any text too; undefined when it has none (or Helm cannot compile it) */
const paramTypesOf = (route: HelmRoute): HelmParamTypes | undefined => {
  const { path: pattern, params } = routeParts(route)
  try {
    const types = compile(pattern).parts.flatMap((part): [string, HelmValueType][] =>
      typeof part === 'string' ? [] : [[part[0], params[part[0]] ?? 'string']],
    )
    return types.length > 0 ? Object.fromEntries(types) : undefined
  } catch {
    return undefined
  }
}

export type LinkTypesOptions = {
  distRoot: string
  /** The apps built now: the links of theirs, and their routes as built */
  built: string[]
  /** The workspace's apps: the routes of one not built now are its source's, what a link to it was built against */
  projects: MarinerProject[]
  scan?: ScanApp
}

/**
 * Writes what the params of the routes the apps built now link to hold into their manifests (`helm.links`' `types`):
 * the target app's routes as built now, else as its source has them, else (no app of the workspace) as its manifest in
 * the dir does. `sail check` compares them with the routes a page may run the app with
 */
export const writeLinkTypes = async ({ distRoot, built, projects, scan = scanApp }: LinkTypesOptions) => {
  const manifestOf = (app: string) => readJsonSync<AppManifest>(path.join(distRoot, app, FILES.manifest))
  const manifests = new Map<string, AppManifest>()
  for (const app of built) {
    const manifest = manifestOf(app)
    if (manifest?.name) manifests.set(app, manifest)
  }
  const usages = new Map<string, Promise<HelmUsage | undefined>>()
  const usageOf = (app: string) => {
    let usage = usages.get(app)
    if (!usage) {
      const project = projects.find((one) => one.mariner === app && one.navigator)
      usage =
        manifests.has(app) || !project
          ? Promise.resolve((manifests.get(app) ?? manifestOf(app))?.helm)
          : scan(project).then(({ helm }) => helm)
      usages.set(app, usage)
    }
    return usage
  }

  for (const [app, manifest] of manifests) {
    const links = manifest.helm?.links
    if (!links || links.targets.length === 0) continue
    const targets = await Promise.all(
      links.targets.map(async ({ types: _, ...target }) => {
        const colon = target.to.indexOf(':')
        const table = pageTableOf(await usageOf(target.to.slice(0, colon)))
        const name = target.to.slice(colon + 1)
        const types = Object.hasOwn(table, name) ? paramTypesOf(table[name]) : undefined
        return { ...target, ...(types && { types }) }
      }),
    )
    const written: AppManifest = { ...manifest, helm: { ...manifest.helm!, links: { ...links, targets } } }
    await fs.writeFile(path.join(distRoot, app, FILES.manifest), JSON.stringify(written, null, 2) + '\n')
  }
}
