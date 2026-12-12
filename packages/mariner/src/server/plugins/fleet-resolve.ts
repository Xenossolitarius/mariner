import {
  type Alias,
  type AliasOptions,
  mergeAlias,
  normalizePath,
  type Plugin,
  type ResolverFunction,
  type UserConfig,
} from 'vite'
import { escapeRegExp } from '../utils/url'

/** An app of a shared fleet: its root and its config's `resolve` */
export type FleetAppResolve = { root: string; resolve?: UserConfig['resolve'] }

/** Vite's list form of `resolve.alias` */
const listOf = (alias: AliasOptions | undefined) => mergeAlias([], alias ?? []) as Alias[]

/** Whether an alias applies to an import, as in Vite: the name itself or a path below it */
const matches = ({ find }: Alias, id: string) =>
  typeof find === 'string' ? id === find || id.startsWith(`${find}/`) : new RegExp(find).test(id)

const same = (a: Alias, b: Alias) =>
  typeof a.find === typeof b.find && String(a.find) === String(b.find) && a.replacement === b.replacement

/** The import an alias makes of another, as in Vite */
const replaced = ({ find, replacement }: Alias, id: string) =>
  typeof find === 'string' ? replacement + id.slice(find.length) : id.replace(find, replacement)

/** Whether one import may match both (`@` and `@/shared`); what a RegExp matches is not known, so any */
const overlap = (a: Alias, b: Alias) =>
  typeof a.find !== 'string' || typeof b.find !== 'string' || matches(a, b.find) || matches(b, a.find)

/**
 * The fleet's aliases: what no app contradicts is the whole fleet's, as its plugins are; where two apps say something
 * else for the same import (each its own `@`), each app has its own
 */
const splitAliases = (lists: Alias[][]) => {
  const has = (list: Alias[], alias: Alias) => list.some((other) => same(other, alias))
  const contradicted = (alias: Alias, own: Alias[]) =>
    lists.some((list) =>
      list.some((other) => overlap(alias, other) && !same(alias, other) && !(has(own, other) && has(list, alias))),
    )
  const fleet: Alias[] = []
  const apps = lists.map((own) =>
    own.filter((alias) => {
      if (contradicted(alias, own)) return true
      if (!has(fleet, alias)) fleet.push(alias)
      return false
    }),
  )
  return { fleet, apps }
}

/**
 * What a shared fleet's one Vite takes of its apps' `resolve`: their aliases and `tsconfigPaths` (each file's nearest
 * tsconfig, so on for all when one app asks). An alias the apps agree on, or only one has, is Vite's own
 * (`resolve.alias`). One they do not agree on applies by the importing file: each app's files get their app's, a file
 * of no app (a package, a folder the apps share) none of them.
 *
 * The plugin goes first, where Vite applies aliases. Vite resolves what stylesheets (`@import`, `url()`) and dynamic
 * imports with variables name with resolvers of its own, which run no plugin but read the resolved config's aliases on
 * first use: an entry there asks the plugin (a user's `customResolver` is deprecated, and not read here)
 */
export const fleetResolve = (apps: FleetAppResolve[]): { resolve: UserConfig['resolve']; plugins: Plugin[] } => {
  const { fleet, apps: own } = splitAliases(apps.map((app) => listOf(app.resolve?.alias)))
  const resolve = {
    ...(fleet.length > 0 && { alias: fleet }),
    ...(apps.some((app) => app.resolve?.tsconfigPaths) && { tsconfigPaths: true }),
  }
  const aliases = own.flat()
  if (aliases.length === 0) return { resolve, plugins: [] }

  // The longest root first: an app nested in another's folder is its own
  const byRoot = apps
    .map((app, index) => ({ dir: `${normalizePath(app.root)}/`, aliases: own[index] }))
    .sort((a, b) => b.dir.length - a.dir.length)
  const aliased = (id: string, importer: string | undefined) => {
    if (!importer) return undefined
    const file = normalizePath(importer)
    const alias = byRoot.find((app) => file.startsWith(app.dir))?.aliases.find((one) => matches(one, id))
    return alias && replaced(alias, id)
  }

  // As Vite's own aliases: a target that is no file (a glob, a missing one) is given back, and marked
  const resolveAliased: Extract<Plugin['resolveId'], (...args: never[]) => unknown> = async function (
    id,
    importer,
    options,
  ) {
    const target = aliased(id, importer)
    if (target === undefined) return null
    const found = await this.resolve(target, importer, { ...options, skipSelf: true })
    return found ?? { id: target, meta: { 'vite:alias': { noResolved: true } } }
  }

  return {
    resolve,
    plugins: [
      {
        name: 'mariner-fleet-aliases',
        enforce: 'pre',
        configResolved(config) {
          // The environments' are there too, if not in Vite's types
          const resolved = [config, ...Object.values(config.environments)].map(
            ({ resolve: one }) => one as { alias: Alias[] },
          )
          for (const list of new Set(resolved.map((one) => one.alias))) {
            list.push({ find: /^/, replacement: '', customResolver: resolveAliased as ResolverFunction })
          }
        },
        resolveId: {
          filter: {
            id: aliases.map(({ find }) =>
              typeof find === 'string' ? new RegExp(`^${escapeRegExp(find)}(?:/|$)`) : find,
            ),
          },
          handler: resolveAliased,
        },
      },
    ],
  }
}
