// Release ids, with no imports: the CLI's options check `--release` without loading the releases code

/** A release id: letters, digits, `.`, `_` and `-`, starting with a letter or digit, at most 64 */
export const RELEASE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

export const isReleaseId = (id: string) => RELEASE_ID.test(id)

/** `current`: the word that names an app's live release wherever a release id goes (overrides) */
export const CURRENT = 'current'

/** Why an id is not one (undefined: it is) */
export const releaseIdProblem = (id: string) =>
  isReleaseId(id) && id !== CURRENT
    ? undefined
    : `A release id is letters, digits, ".", "_" and "-", starting with a letter or digit, at most 64 (and not "${CURRENT}"): got "${id}"`
