// `mariner-fe/next` (server rendering, experimental): the request header `marinerProxy` notes the page's URL in (a
// Server Component knows the request's headers, not its path: the apps' routes and `context.request` need it). Set by
// the proxy on every request it sees, so a visitor's own value never reaches the renders
export const URL_HEADER = 'mariner-url'
