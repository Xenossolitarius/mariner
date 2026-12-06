// Imports nothing: the build's report (`build/report.ts`) uses it without loading the link step

/**
 * What is wrong with an import outside the dir's base (after the importer's name): `loads /_shared/vue@3/…,
 * outside /mfe/ …`. Code names root-relative URLs with the `--rootBase` it was built with, so a dir copied
 * under another base must be built (or linked from its own build) with that base
 */
export const outsideBaseText = (url: string, base: string) => {
  const rootBase = base.replace(/^\/|\/$/g, '')
  return `loads ${url}, outside ${base}, where this dist dir is served: it was built for another --rootBase (build it again with ${rootBase ? `--rootBase ${rootBase}` : 'no --rootBase'})`
}
