// Server rendering (experimental): what the serve handler loads when it renders (the render endpoint, the preview
// pages' server render), given as a part by `createMarinerHandler` and loaded on first use, so a handler without it
// (the Nitro module's) carries none of it: no render scope, no `node:async_hooks` fallback

export { createRenderService } from './service'
export { servicePreviewRenderer } from './preview-renderer'
