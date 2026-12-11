// Mariner in front of the page (server rendering, experimental): what the serve handler loads when it proxies a site
// (`proxy`) or answers the page endpoint (`render`: a backend's page posted whole, rendered as the proxy's buffered
// pages), given as a part by `createMarinerHandler` and loaded on first use, so a handler without it carries none of
// it. No imports of Node

export { createPageEndpoint } from './page-endpoint'
export { createProxy } from './proxy'
