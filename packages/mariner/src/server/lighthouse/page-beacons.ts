import type { AppManifest } from '../build/manifest'

// What the import maps note for the page's Lighthouse (`window.__MARINER__.lighthouse`). No Node and nothing at run
// time: the serve handler writes them per request, outside Node too

/**
 * The beacons the apps define, for the page: each one's `initial` when it is a JSON literal (what `lighthouse(key)`
 * reads before the definer loads) and its actions' and tasks' names (methods every app's handle has before then: a
 * task's gives a promise; `tasks` only when there is one). `persisted`: the keys a definition persists, for a
 * server's renders alone (never written into a page)
 */
export type PageBeacons = {
  initial: Record<string, unknown>
  actions: Record<string, string[]>
  tasks?: Record<string, string[]>
  persisted?: string[]
}

/** Adds the names to the key's, sorted, when there are any */
const addNames = (names: Record<string, string[]>, key: string, added: readonly string[] = []) => {
  const all = new Set([...(names[key] ?? []), ...added])
  if (all.size > 0) names[key] = [...all].sort()
}

/**
 * The page's beacons from the apps' manifests (`lighthouse.defines`; by app name: the first literal `initial` a key
 * has wins, the actions and tasks of every definition); undefined when no app defines one
 */
export const pageBeaconsOf = (manifests: Pick<AppManifest, 'name' | 'lighthouse'>[]): PageBeacons | undefined => {
  const initial: Record<string, unknown> = {}
  const actions: Record<string, string[]> = {}
  const tasks: Record<string, string[]> = {}
  const persisted = new Set<string>()
  let defined = false
  for (const manifest of [...manifests].sort((a, b) => a.name.localeCompare(b.name))) {
    for (const definition of manifest.lighthouse?.defines ?? []) {
      defined = true
      if (definition.persist) persisted.add(definition.key)
      if (definition.literal && 'initial' in definition && !Object.hasOwn(initial, definition.key)) {
        initial[definition.key] = definition.initial
      }
      addNames(actions, definition.key, definition.actions)
      addNames(tasks, definition.key, definition.tasks)
    }
  }
  if (!defined) return undefined
  return {
    initial,
    actions,
    ...(Object.keys(tasks).length > 0 && { tasks }),
    ...(persisted.size > 0 && { persisted: [...persisted].sort() }),
  }
}
