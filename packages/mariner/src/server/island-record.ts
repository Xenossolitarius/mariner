// The island runtime's record and what the import maps note of it, with no runtime imports: the serve handler
// (which runs outside Node too), the build and the import map scripts share them

/**
 * The record of a dist dir's island runtime (`mariner-island.json`, which `sail build`, `sail link` and `sail
 * map` write with it): which mariner-fe wrote it, its content-hashed copy (immutable: cache it for good, load
 * it with `integrity`) and its sourcemap. The import maps note the same for the page
 * (`window.__MARINER__.island`)
 */
export type IslandRecord = {
  version: 1
  /** The mariner-fe version that wrote the runtime (its banner says the same) */
  mariner: string
  /** The content-hashed copy, relative to the dir: `mariner-island-[hash].js` */
  file: string
  /** Its subresource integrity (sha384), the same for `mariner-island.js` while it is current */
  integrity: string
  /** Its sourcemap, relative to the dir (null: none) */
  map: string | null
}

/** A record Mariner can read (null: anything else) */
export const islandRecordOf = (value: unknown): IslandRecord | null => {
  const record = value as Partial<IslandRecord> | null
  return record?.version === 1 &&
    typeof record.mariner === 'string' &&
    typeof record.file === 'string' &&
    /^mariner-island-[\w-]{8}\.js$/.test(record.file) &&
    typeof record.integrity === 'string'
    ? { version: 1, mariner: record.mariner, file: record.file, integrity: record.integrity, map: record.map ?? null }
    : null
}

/**
 * The island runtime of the dir, as both scripts note it for the page (`window.__MARINER__.island`): its
 * content-hashed copy (`mariner-island-[hash].js`, relative to the dir), integrity and mariner-fe version
 */
export type IslandNote = { file: string; integrity: string; version: string }

/** The note of a dir's island record (none without one) */
export const islandNoteOf = (record: IslandRecord | null): IslandNote | undefined =>
  record ? { file: record.file, integrity: record.integrity, version: record.mariner } : undefined
