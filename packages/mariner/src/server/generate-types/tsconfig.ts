import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import type * as Experimental from 'rolldown/experimental'
import { findInstalledPackage } from '../shared/packages'

const require = createRequire(import.meta.url)

/** The nearest `tsconfig.json` from the app's root up (as TypeScript and rolldown-plugin-dts find it) */
export const findTsconfig = (root: string): string | null => {
  let dir = path.resolve(root)
  while (true) {
    const file = path.join(dir, 'tsconfig.json')
    if (fs.existsSync(file)) return file
    const parent = path.dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

/** A tsconfig's text as JSON: comments and trailing commas (which tsconfig allows) dropped; null if it is not */
export const parseJsonc = (text: string): unknown => {
  let out = ''
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (char === '"') {
      const start = i
      for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === '\\') i++
      out += text.slice(start, i + 1)
    } else if (char === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++
      out += '\n'
    } else if (char === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2)
      if (i === -1) break
      i++
    } else out += char
  }
  try {
    return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'))
  } catch {
    return null
  }
}

/** What this reads of a tsconfig */
type Tsconfig = { extends?: unknown; references?: unknown; contentMappers?: unknown }

/** A JSON file's object, `{}` for one that cannot be read (its reader reports it: TypeScript, rolldown-plugin-dts) */
const readConfig = (file: string): Tsconfig => {
  try {
    return (parseJsonc(fs.readFileSync(file, 'utf8')) ?? {}) as Tsconfig
  } catch {
    return {}
  }
}

const isFile = (file: string) => fs.statSync(file, { throwIfNoEntry: false })?.isFile() ?? false

/** The file an `extends` names: a path from its config's dir, or a package's (`@vue/tsconfig/tsconfig.dom.json`) */
const extendedConfig = (name: string, from: string) => {
  if (/^\.{0,2}\//.test(name) || path.isAbsolute(name)) {
    const file = path.resolve(path.dirname(from), name)
    return [file, `${file}.json`].find(isFile)
  }
  const { resolve } = createRequire(from)
  for (const id of [name, `${name}.json`, `${name}/tsconfig.json`]) {
    try {
      const file = resolve(id)
      if (file.endsWith('.json')) return file
    } catch {
      // Not under this name
    }
  }
  return undefined
}

/**
 * The extensions a content mapper takes: its `extensions`, else (from TypeScript 7.1 RC on they may be left out) those
 * its package declares
 */
const mapperExtensions = (mapper: unknown, from: string): string[] => {
  const { package: name, extensions } = (mapper ?? {}) as { package?: unknown; extensions?: unknown }
  if (Array.isArray(extensions)) return extensions.filter((extension) => typeof extension === 'string')
  // Not installed: none (TypeScript says so)
  const installed = typeof name === 'string' ? findInstalledPackage(name, path.dirname(from)) : null
  const { typescript } = (installed?.packageJson ?? {}) as { typescript?: { contentMapper?: { extensions?: unknown } } }
  return mapperExtensions({ extensions: typescript?.contentMapper?.extensions ?? [] }, from)
}

/** A config's content mappers' extensions, or the ones it inherits: undefined when no config of the chain names any */
const inheritedExtensions = (file: string, seen: Set<string>): string[] | undefined => {
  if (seen.has(file)) return undefined
  seen.add(file)
  const config = readConfig(file)
  if (Array.isArray(config.contentMappers)) {
    return [...new Set(config.contentMappers.flatMap((mapper) => mapperExtensions(mapper, file)))]
  }
  for (const name of [config.extends].flat().toReversed()) {
    const base = typeof name === 'string' ? extendedConfig(name, file) : undefined
    const mapped = base === undefined ? undefined : inheritedExtensions(base, seen)
    if (mapped) return mapped
  }
  return undefined
}

/**
 * The extensions a tsconfig's content mappers take (`contentMappers`, TypeScript 7.1+: `.vue` with
 * `@vue/content-mapper`). A config's own entries replace those of the configs it extends, the last extended first
 */
export const mappedExtensions = (file: string): string[] => inheritedExtensions(file, new Set()) ?? []

/**
 * The tsconfig a navigator is compiled with: the nearest `tsconfig.json`, or, when that one only lists others
 * (`references`, as create-vue and create-vite write it), the one of them that includes the navigator
 */
export const appTsconfig = (root: string, entry: string): string | null => {
  const nearest = findTsconfig(root)
  const references = nearest && readConfig(nearest).references
  if (!nearest || !Array.isArray(references) || references.length === 0) return nearest
  try {
    const { resolveTsconfig } = require('rolldown/experimental') as typeof Experimental
    return resolveTsconfig(entry)?.tsconfigFilePaths[0] ?? nearest
  } catch {
    // One that cannot be read (a missing `extends`): TypeScript reports it
    return nearest
  }
}
