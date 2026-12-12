import fs from 'node:fs'
import path from 'node:path'
import {
  type NormalizedRoutes,
  reactRouterTable,
  type ReactRouteObject,
  type RouteIssue,
  type VueRouteRecord,
  vueRouterTable,
} from '../../helm/normalize'
import { compile } from '../../helm/pattern'
import { declarationSources, resolveSource } from '../dev/sources'
import { loadParser, type Parser } from '../link/specifiers'
import type { HistoryDefaults, HistoryKind } from './facade'
import {
  deref,
  isObject,
  type Language,
  type LoadModule,
  OPAQUE,
  readModuleRoutes,
  type ReadTable,
  templateLinks,
  type Value,
} from './module-routes'
import type {
  HelmLinks,
  HelmLinkTarget,
  HelmParamTypes,
  HelmTable,
  HelmUnread,
  HelmUsage,
  HelmValueType,
} from './types'

// An app's routes and links, read from its source by the build (when its code first imports Helm) and by `sail dev`
// (kept current as its files change): the navigator and the modules its relative imports reach, as the types watcher
// follows them (`dev/sources.ts`), each module that names `mariner-fe/helm` read with Rolldown's parser
// (`module-routes.ts`) and its tables normalized as the run time does (`helm/normalize.ts`). A chunk of its own: an
// app that never imports Helm never loads it

/** A module that may declare routes or links: its text names Helm */
export const HELM_CODE = /mariner-fe\/helm/

/** What the build read of an app: its manifest's `helm`, and its histories' defaults */
export type AppScan = {
  /** The app's routes and links, as its manifest records them (`helm`); absent: none */
  helm?: HelmUsage
  /** What each history's options default to for the app (`historyModule`) */
  defaults: Partial<Record<HistoryKind, HistoryDefaults>>
  /** The files read (the navigator's relative imports, followed), absolute */
  files: string[]
}

export type ScanOptions = {
  /** The app's root: the files' paths in the manifest are relative to it */
  root: string
  /** The navigator module */
  entry: string
  /**
   * Modules of the app the build saw name Helm that relative imports from the navigator do not reach (an alias):
   * read too, said in `unread` when they make a history (its defaults are made before they are read)
   */
  extra?: string[]
}

const languageOf = (file: string): Language => (/\.[cm]?ts$/.test(file) ? 'ts' : file.endsWith('.tsx') ? 'tsx' : 'jsx')

const SCRIPT_BLOCK = /<script\b([^>]*)>([\s\S]*?)<\/script>/g

/** A Vue component's script blocks as one module (`<script>` and `<script setup>`), and the language they are in */
export const vueScript = (sfc: string): { code: string; language: Language } => {
  let language: Language = 'jsx'
  const blocks: string[] = []
  for (const [, attributes, code] of sfc.matchAll(SCRIPT_BLOCK)) {
    const lang = /\blang\s*=\s*["']([^"']+)["']/.exec(attributes)?.[1]
    if (lang === 'ts') language = language === 'tsx' ? 'tsx' : 'ts'
    if (lang === 'tsx') language = 'tsx'
    blocks.push(code)
  }
  return { code: blocks.join('\n'), language }
}

/** A Vue component's template (the outermost `<template>`), or '' */
const vueTemplate = (sfc: string) => {
  const start = /<template\b[^>]*>/.exec(sfc)
  const end = sfc.lastIndexOf('</template>')
  return start && end > start.index ? sfc.slice(start.index + start[0].length, end) : ''
}

/**
 * A source file's script, as the parser reads it: a Vue or Svelte component's script blocks (Svelte's `<script>` and
 * `<script module>` alike), else the file in its language
 */
export const moduleCode = (file: string, text: string) =>
  file.endsWith('.vue') || file.endsWith('.svelte') ? vueScript(text) : { code: text, language: languageOf(file) }

const read = (file: string) => {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

/** A module's relative imports, one away: its code */
const loaderFor =
  (from: string): LoadModule =>
  (specifier) => {
    if (!specifier.startsWith('.')) return null
    const file = resolveSource(from, specifier)
    const text = file === undefined ? null : read(file)
    return text === null ? null : moduleCode(file!, text)
  }

/** The route records of vue-router as `vueRouterTable` takes them; what is not a literal said in `note` */
const vueRecords = (
  value: Value,
  note: (message: string) => void,
  where = 'createRouter’s routes',
): VueRouteRecord[] => {
  const list = deref(value)
  if (!Array.isArray(list)) {
    note(`${where} are not a list the build can read (registerRoutes(router) registers them at run time)`)
    return []
  }
  return list.flatMap((item): VueRouteRecord[] => {
    const record = deref(item)
    const routePath = isObject(record) ? deref(record.path) : undefined
    if (!isObject(record) || typeof routePath !== 'string') {
      note(`a route of ${where} is not an object with a literal path the build can read`)
      return []
    }
    const name = deref(record.name)
    if (name === OPAQUE)
      note(`the route ${routePath} has a name that is not a literal: the build knows it by its pattern`)
    const alias = deref(record.alias)
    const aliases = Array.isArray(alias) ? alias.map(deref) : alias
    if (
      aliases !== undefined &&
      typeof aliases !== 'string' &&
      !(Array.isArray(aliases) && aliases.every((a) => typeof a === 'string'))
    ) {
      note(`the route ${routePath} has an alias that is not a literal: the build leaves it out`)
    }
    const children = deref(record.children)
    const present = (key: string) => {
      const value = deref(record[key])
      return value !== undefined && value !== null
    }
    const components = deref(record.components)
    return [
      {
        path: routePath,
        ...(typeof name === 'string' && { name }),
        ...(typeof aliases === 'string' && { alias: aliases }),
        ...(Array.isArray(aliases) && aliases.every((a) => typeof a === 'string') && { alias: aliases as string[] }),
        ...(present('component') && { component: true }),
        ...(present('redirect') && { redirect: true }),
        ...((isObject(components) ? Object.keys(components).length > 0 : present('components')) && {
          components: { default: true },
        }),
        ...(children !== undefined && {
          children: vueRecords(children, note, `the children of ${routePath}`),
        }),
      },
    ]
  })
}

/** React Router's route objects as `reactRouterTable` takes them */
const reactRoutes = (
  value: Value,
  note: (message: string) => void,
  where = 'the router’s routes',
): ReactRouteObject[] => {
  const list = deref(value)
  if (!Array.isArray(list)) {
    note(`${where} are not a list the build can read (the data router registers them at run time)`)
    return []
  }
  return list.flatMap((item): ReactRouteObject[] => {
    const route = deref(item)
    if (!isObject(route)) {
      note(`a route of ${where} is not an object the build can read`)
      return []
    }
    const routePath = deref(route.path)
    const id = deref(route.id)
    if (routePath !== undefined && typeof routePath !== 'string') {
      note(`a route of ${where} has a path that is not a literal the build can read`)
      return []
    }
    if (id === OPAQUE)
      note(`the route ${routePath ?? '(index)'} has an id that is not a literal: the build knows it by its pattern`)
    const children = deref(route.children)
    return [
      {
        ...(typeof routePath === 'string' && { path: routePath }),
        ...(typeof id === 'string' && { id }),
        ...(deref(route.index) === true && { index: true }),
        ...(children !== undefined && {
          children: reactRoutes(children, note, `the children of ${routePath ?? '(index)'}`),
        }),
      },
    ]
  })
}

/** What a param or a query key holds, in writing: `Number`, `String`, a list of strings; undefined for anything else */
const valueTypeOf = (value: Value): HelmValueType | undefined => {
  const type = deref(value)
  if (type === Number || type === 'number') return 'number'
  if (type === String || type === 'string') return 'string'
  const items = Array.isArray(type) ? type.map(deref) : [undefined]
  return items.every((item) => typeof item === 'string') ? items : undefined
}

/** The types of a route's params (`{ id: Number }`), those the build cannot read said in `note` and left as any text */
const paramTypesOf = (value: Value, name: string, note: (message: string) => void): HelmParamTypes => {
  const params = deref(value)
  if (params === undefined) return {}
  if (!isObject(params)) {
    note(`the params of the route ${name} of defineRoutes are not an object literal the build can read`)
    return {}
  }
  const types: HelmParamTypes = {}
  for (const [param, entry] of Object.entries(params)) {
    const type = valueTypeOf(entry)
    if (type) types[param] = type
    else
      note(
        `the type of ${param} in the route ${name} of defineRoutes is not Number, String or a list of strings the build can read`,
      )
  }
  return types
}

/** A `defineRoutes()` table: its patterns and their params' types checked as Helm compiles them */
const defineRoutesTable = (
  value: Value,
  note: (message: string) => void,
): NormalizedRoutes & { params?: HelmTable['params'] } => {
  const object = deref(value)
  const table: Record<string, string> = {}
  const params: Record<string, HelmParamTypes> = {}
  const issues: RouteIssue[] = []
  if (!isObject(object)) {
    note('defineRoutes’ table is not an object literal the build can read')
    return { table, issues }
  }
  for (const [name, entry] of Object.entries(object)) {
    const route = deref(entry)
    const pattern = isObject(route) ? deref(route.path) : route
    if (typeof pattern !== 'string') {
      note(`the route ${name} of defineRoutes has a pattern that is not a literal the build can read`)
      continue
    }
    const types = isObject(route) ? paramTypesOf(route.params, name, note) : {}
    try {
      compile(pattern, types)
      table[name] = pattern
      // Any text is what a param holds without a type
      const typed = Object.entries(types).filter(([, type]) => type !== 'string')
      if (typed.length > 0) params[name] = Object.fromEntries(typed)
    } catch (error) {
      issues.push({
        path: pattern,
        name,
        problem: (error as Error).message.replace(/^mariner helm: /, ''),
        outcome: 'skipped',
      })
    }
  }
  return { table, issues, ...(Object.keys(params).length > 0 && { params }) }
}

/** The query keys of a `defineQuery()`, each with what it holds */
const queryKeysOf = (value: Value, note: (message: string) => void): Record<string, HelmValueType> => {
  const object = deref(value)
  const keys: Record<string, HelmValueType> = {}
  if (!isObject(object)) {
    note('defineQuery’s keys are not an object literal the build can read')
    return keys
  }
  for (const [key, entry] of Object.entries(object)) {
    const type = valueTypeOf(entry)
    // The key is the app's whatever it holds: any text, for a type the build cannot read
    keys[key] = type ?? 'string'
    if (!type) note(`the type of the query key ${key} is not Number, String or a list of strings the build can read`)
  }
  return keys
}

/** One table as the manifest records it, normalized */
const recordOf = (table: ReadTable, file: string, note: (message: string) => void): HelmTable | null => {
  const normalized: NormalizedRoutes & { params?: HelmTable['params'] } =
    table.kind === 'vue-router'
      ? vueRouterTable(vueRecords(table.value, note))
      : table.kind === 'react-router'
        ? reactRouterTable(reactRoutes(table.value, note))
        : defineRoutesTable(table.value, note)
  if (Object.keys(normalized.table).length === 0 && normalized.issues.length === 0) return null
  return {
    kind: table.kind,
    file,
    routes: normalized.table,
    ...(normalized.params && { params: normalized.params }),
    ...(table.base !== undefined && { base: table.base }),
    ...(normalized.issues.length > 0 && { issues: normalized.issues }),
  }
}

/**
 * The links once each (by target and param keys), sorted. A route only named (`params: null`: a handle used without
 * params, `useHelm(key)`) is left out when the app links to it with params too: those check its name already, and say
 * when the app reads its match (`reads`; null says it may)
 */
const mergeLinks = (links: HelmLinkTarget[], dynamic: number): HelmLinks | undefined => {
  const seen = new Map<string, HelmLinkTarget>()
  const linked = new Set(links.filter((link) => link.params).map((link) => link.to))
  const read = new Set(links.filter((link) => link.reads).map((link) => link.to))
  for (const { to, params } of links) {
    if (!params && linked.has(to)) continue
    seen.set(`${to} ${params?.join(',') ?? '?'}`, { to, params, ...(params && read.has(to) && { reads: true }) })
  }
  const targets = [...seen.values()].sort(
    (a, b) => a.to.localeCompare(b.to) || (a.params ?? []).join(',').localeCompare((b.params ?? []).join(',')),
  )
  if (targets.length === 0 && dynamic === 0) return undefined
  return { targets, ...(dynamic > 0 && { dynamic }) }
}

/**
 * What an app declares of routes and links, read from its source: its manifest's `helm`, and the defaults of its
 * histories (vue-router: the first vue-router table and the others under the same base; React Router's
 * declarative history: its `<Route>`s and `basename`). The parser loads only when a file names Helm
 */
export const scanAppRoutes = async ({ root, entry, extra = [] }: ScanOptions): Promise<AppScan> => {
  const reached = new Set(declarationSources(entry))
  const files = [...new Set([...reached, ...extra.map((file) => path.normalize(file))])]
  const relative = (file: string) => path.relative(root, file).split(path.sep).join('/')
  const tables: (HelmTable & { declarative?: true })[] = []
  const unread: HelmUnread[] = []
  const links: HelmLinkTarget[] = []
  const query: Record<string, HelmValueType> = {}
  let dynamic = 0
  let parser: Parser | undefined

  for (const file of files) {
    const text = read(file)
    if (text === null || !HELM_CODE.test(text)) continue
    parser ??= await loadParser()
    const { code, language } = moduleCode(file, text)
    const note = (message: string) => unread.push({ file: relative(file), message })
    const found = readModuleRoutes(parser, code, language, loaderFor(file))
    if (!found) {
      note('does not parse: the build reads no route or link in it')
      continue
    }
    found.unread.forEach(note)
    for (const table of found.tables) {
      const record = recordOf(table, relative(file), note)
      if (!record) continue
      tables.push({ ...record, ...(table.declarative && { declarative: true as const }) })
      if (!reached.has(file) && table.kind !== 'defineRoutes') {
        note(
          `is not reached by relative imports from the navigator: its ${table.kind} table is in the manifest, but its history was made without it (import it with a relative path, or call registerRoutes(router))`,
        )
      }
    }
    for (const keys of found.queries) Object.assign(query, queryKeysOf(keys, note))
    links.push(...found.links)
    dynamic += found.dynamicLinks
    if (file.endsWith('.vue')) {
      const template = templateLinks(vueTemplate(text), found.linkComponents, parser)
      links.push(...template.links)
      dynamic += template.dynamic
    }
  }

  const defaults: AppScan['defaults'] = {}
  const vue = tables.filter((table) => table.kind === 'vue-router' && reached.has(path.join(root, table.file)))
  if (vue.length > 0) {
    const base = vue[0].base
    defaults['vue-router'] = {
      routes: Object.assign({}, ...vue.filter((table) => table.base === base).map((table) => table.routes)),
    }
  }
  const declarative = tables.filter((table) => table.declarative && reached.has(path.join(root, table.file)))
  if (declarative.length > 0) {
    defaults['react-router'] = {
      routes: Object.assign({}, ...declarative.map((table) => table.routes)),
      ...(declarative[0].base !== undefined && { basename: declarative[0].base }),
    }
  }

  const recordedLinks = mergeLinks(links, dynamic)
  const keys = Object.keys(query).sort()
  const helm: HelmUsage | undefined =
    tables.length > 0 || unread.length > 0 || keys.length > 0 || recordedLinks
      ? {
          tables: tables.map(({ declarative: _, ...table }) => table),
          ...(unread.length > 0 && { unread }),
          ...(keys.length > 0 && { query: Object.fromEntries(keys.map((key) => [key, query[key]])) }),
          ...(recordedLinks && { links: recordedLinks }),
        }
      : undefined
  return {
    ...(helm && { helm }),
    defaults,
    files: [...reached],
  }
}
