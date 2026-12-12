import fs from 'node:fs'

/**
 * A dir's entries by name, as Node gives them. Bun and Deno give them as the file system does, so what a build or a
 * server lists (apps, releases, shared packages) came in another order there
 */
export const entriesIn = (dir: string): fs.Dirent[] =>
  fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))
