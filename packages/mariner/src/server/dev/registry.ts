// Where `next dev` and `nuxt dev` find a running `sail dev` (server rendering, experimental: `mariner-fe/next` and
// `mariner-fe/nuxt` in development, without a build). Each `sail dev` notes itself in a file of its own,
// `{tmpdir}/mariner-dev-{uid}/{pid}.json` (its origin, root base, working directory, start), written when it listens
// and removed when it stops; a reader takes the notes whose process still runs (a note a killed process left is removed
// by the next reader). No port to agree on: `next dev` and `nuxt dev` default to sail dev's own (3000) and move on.
// Node's modules are taken when a function runs (`process.getBuiltinModule`), never imported: the Node entries of
// `mariner-fe/next` and `mariner-fe/nuxt` hold this module, and their static graphs stay without `node:` imports

const fs = () => process.getBuiltinModule('node:fs')
const path = () => process.getBuiltinModule('node:path')

/** A running `sail dev` as it notes itself */
export type DevServerNote = {
  v: 1
  pid: number
  /** Its origin (`http://localhost:3000`): its render endpoint is `{url}/{rootBase}/_mariner/render` */
  url: string
  /** Its `--rootBase` (`''` for none) */
  rootBase: string
  /** Its working directory: of two, the one nearer the caller's wins */
  cwd: string
  /** When it started (ms since the epoch): of two as near, the newer wins */
  started: number
}

/** The notes' directory: the user's own (a shared `/tmp` has other users' too) */
export const devRegistryDir = (tmp = process.getBuiltinModule('node:os').tmpdir()) =>
  path().join(tmp, `mariner-dev-${process.getuid?.() ?? 'user'}`)

/** Whether a process runs (a signal 0 to it: `EPERM` is another user's, running) */
const running = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * Notes a `sail dev` (this process) for `next dev` and `nuxt dev`: returns what removes the note (also when the process
 * exits). A failure (a read-only temp dir) notes nothing: the dev server runs as it would
 */
export const noteDevServer = (
  note: Pick<DevServerNote, 'url' | 'rootBase' | 'cwd'>,
  dir = devRegistryDir(),
): (() => void) => {
  const file = path().join(dir, `${process.pid}.json`)
  const content: DevServerNote = { v: 1, pid: process.pid, ...note, started: Date.now() }
  try {
    fs().mkdirSync(dir, { recursive: true, mode: 0o700 })
    // Whole or not at all: a reader never sees half a note
    const partial = `${file}.${Date.now()}.tmp`
    fs().writeFileSync(partial, JSON.stringify(content), { mode: 0o600 })
    fs().renameSync(partial, file)
  } catch {
    return () => {}
  }
  let removed = false
  const remove = () => {
    if (removed) return
    removed = true
    process.off('exit', remove)
    try {
      fs().unlinkSync(file)
    } catch {
      // Gone already
    }
  }
  process.on('exit', remove)
  return remove
}

const isNote = (value: unknown): value is DevServerNote => {
  const note = value as Partial<DevServerNote> | null
  return (
    !!note &&
    note.v === 1 &&
    Number.isInteger(note.pid) &&
    typeof note.url === 'string' &&
    /^https?:\/\//.test(note.url) &&
    typeof note.rootBase === 'string' &&
    typeof note.cwd === 'string' &&
    typeof note.started === 'number'
  )
}

/** The running `sail dev`s' notes (a note whose process is gone removed) */
export const runningDevServers = (dir = devRegistryDir()): DevServerNote[] => {
  let names: string[]
  try {
    names = fs().readdirSync(dir)
  } catch {
    return []
  }
  const notes: DevServerNote[] = []
  for (const name of names) {
    if (!/^\d+\.json$/.test(name)) continue
    const file = path().join(dir, name)
    let note: unknown
    try {
      note = JSON.parse(fs().readFileSync(file, 'utf8'))
    } catch {
      continue
    }
    if (!isNote(note)) continue
    if (running(note.pid)) notes.push(note)
    else fs().rmSync(file, { force: true })
  }
  return notes
}

/** How many leading path segments two absolute paths share */
const sharedDepth = (a: string, b: string) => {
  const one = path().resolve(a).split(path().sep).filter(Boolean)
  const other = path().resolve(b).split(path().sep).filter(Boolean)
  let depth = 0
  while (depth < one.length && one[depth] === other[depth]) depth++
  return depth
}

/**
 * The `sail dev` a caller in `cwd` uses: of the running ones, one with the caller's root base first (when it names
 * one), then the one whose working directory is nearest (the longest shared path), then the newest
 */
export const pickDevServer = (
  notes: readonly DevServerNote[],
  { cwd, rootBase }: { cwd: string; rootBase?: string },
): DevServerNote | undefined => {
  const wanted = rootBase?.replace(/^\/+|\/+$/g, '')
  const score = (note: DevServerNote) => [
    wanted !== undefined && note.rootBase === wanted ? 1 : 0,
    sharedDepth(note.cwd, cwd),
    note.started,
  ]
  // Compared part by part: the first that differs decides
  const above = (one: number[], other: number[]) => {
    const at = one.findIndex((part, index) => part !== other[index])
    return at !== -1 && one[at]! > other[at]!
  }
  let best: { note: DevServerNote; score: number[] } | undefined
  for (const note of notes) {
    const value = score(note)
    if (!best || above(value, best.score)) best = { note, score: value }
  }
  return best?.note
}

/** How long a finder keeps what it found (or that it found none), in ms */
export const DEV_FIND_TTL = 2000

/**
 * A finder of the `sail dev` for a caller in `cwd` (`mariner-fe/next`'s and `mariner-fe/nuxt`'s Node entries, in
 * development): what it found is kept {@link DEV_FIND_TTL} ms, so a `sail dev` started (or restarted on another port)
 * after the app is found within two seconds
 */
export const devServerFinder = ({
  cwd = process.cwd(),
  dir = devRegistryDir(),
  ttl = DEV_FIND_TTL,
} = {}): DevServerFinder => {
  let found: { note: DevServerNote | undefined; at: number; rootBase: string | undefined } | undefined
  return (rootBase?: string): DevServerNote | undefined => {
    const now = Date.now()
    if (found && now - found.at < ttl && found.rootBase === rootBase) return found.note
    const note = pickDevServer(runningDevServers(dir), { cwd, ...(rootBase !== undefined && { rootBase }) })
    found = { note, at: now, rootBase }
    return note
  }
}

/** What finds the running `sail dev` (none: the edge entries, with no file system) */
export type DevServerFinder = (rootBase?: string) => DevServerNote | undefined
