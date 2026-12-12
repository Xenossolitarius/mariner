// `mariner-fe/next` (server rendering, experimental): the request header `marinerProxy` notes the page's URL in (a
// Server Component knows the request's headers, not its path: the apps' routes and `context.request` need it). Set by
// the proxy on every request it sees, so a visitor's own value never reaches the renders
export const URL_HEADER = 'mariner-url'

/**
 * The request header `marinerProxy` notes the app's `basePath` in (none: no `basePath`): Next puts it before the path a
 * `redirect()` is given, and an island's redirect is a path of the page's whole URL
 */
export const BASE_PATH_HEADER = 'mariner-base-path'
