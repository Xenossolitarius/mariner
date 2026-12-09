// The render service of the Nitro module (`render` or `proxy`: server rendering, experimental): what the server build
// imports when the first render comes, the serve handler's render part. Not a package export: the module's virtual
// module imports it by path. Its render scope takes AsyncLocalStorage from `node:async_hooks` where `globalThis` has
// none (Workers: `nodejs_compat`, which Nitro's cloudflare presets turn on)

export { createRenderService, servicePreviewRenderer } from '../server/render/handler-part'
