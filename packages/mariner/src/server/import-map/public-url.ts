// No imports: the CLI checks `--public-url` before it loads the build

/** The origin of `--public-url`; paths belong in `--rootBase`, as apps import each other by root-relative URL */
export const normalizePublicUrl = (publicUrl: string | undefined) => {
  if (!publicUrl) return ''
  let url: URL
  try {
    url = new URL(publicUrl)
  } catch {
    throw new Error(`--public-url must be an absolute URL such as https://cdn.example.com (got "${publicUrl}")`)
  }
  if (url.pathname !== '/' || url.search || url.hash) {
    throw new Error(
      `--public-url is an origin such as https://cdn.example.com; put a path in --rootBase (got "${publicUrl}")`,
    )
  }
  return url.origin
}
