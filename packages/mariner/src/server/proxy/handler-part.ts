// Mariner in front of the page (server rendering, experimental): what the serve handler loads when it proxies a site
// (`proxy`), given as a part by `createMarinerHandler` and loaded on first use, so a handler without it carries none of
// it. No imports of Node

export { createProxy } from './proxy'
