import type { Plugin } from 'vite'

export type BuildAssetUrlsOptions = {
  /**
   * The URL the build's output directory is served from: `/{rootBase}/{app}/` for an app,
   * `/{rootBase}/` for a shared fleet; a full URL with `--public-url`
   */
  base: string
}

/**
 * Asset URLs of a build, made by Vite (hashing, inlining small files, preload paths). From JavaScript
 * they are relative to the importing module (`new URL('logo-[hash].png', import.meta.url)`): a
 * navigator runs on pages of other origins and paths. From CSS they are `base` + file: the CSS is
 * injected into the page, where a relative URL would resolve against the page.
 */
export const buildAssetUrls = (options: BuildAssetUrlsOptions): Plugin => ({
  name: 'mariner-build-asset-urls',
  apply: 'build',
  config: () => ({
    base: options.base,
    experimental: {
      renderBuiltUrl: (_filename, { hostType }) => (hostType === 'js' ? { relative: true } : undefined),
    },
  }),
})
