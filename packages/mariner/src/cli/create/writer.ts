import fs from 'node:fs'
import path from 'node:path'

/**
 * Writes a new app's files and remembers everything it did, so a failure undoes it all: the files and
 * folders it created are removed, a file it changed gets its old content back. It never overwrites a
 * file it did not mean to change (new files are written with the `wx` flag: an existing one fails).
 */
export type Writer = {
  /** Writes a new file (its folders too); fails when the file exists */
  create: (file: string, content: string) => void
  /** Writes a file that may exist (fleet.config.json), keeping its old content for `rollback` */
  replace: (file: string, content: string) => void
  /** What it created, in order (files and folders, absolute) */
  created: () => string[]
  /** Undoes everything, last first; errors are ignored so the rest still goes */
  rollback: () => void
}

export const createWriter = (): Writer => {
  const files: string[] = []
  const folders: string[] = []
  const restores: (() => void)[] = []

  /** Creates the folder and the missing ones above it, noting each */
  const mkdir = (dir: string) => {
    const missing: string[] = []
    for (let current = dir; !fs.existsSync(current); current = path.dirname(current)) missing.unshift(current)
    for (const folder of missing) {
      fs.mkdirSync(folder)
      folders.push(folder)
    }
  }

  return {
    create: (file, content) => {
      mkdir(path.dirname(file))
      fs.writeFileSync(file, content, { flag: 'wx' })
      files.push(file)
    },
    replace: (file, content) => {
      let original: string | null = null
      try {
        original = fs.readFileSync(file, 'utf8')
      } catch {
        // A new file
      }
      mkdir(path.dirname(file))
      fs.writeFileSync(file, content)
      if (original === null) files.push(file)
      else restores.push(() => fs.writeFileSync(file, original!))
    },
    created: () => [...folders, ...files],
    rollback: () => {
      for (const restore of restores.reverse()) {
        try {
          restore()
        } catch {
          // Keep undoing the rest
        }
      }
      for (const file of files.reverse()) fs.rmSync(file, { force: true })
      for (const folder of folders.reverse()) {
        try {
          fs.rmdirSync(folder)
        } catch {
          // Not empty: something else wrote there meanwhile, which is not ours to remove
        }
      }
      restores.length = files.length = folders.length = 0
    },
  }
}
