// The preview pages of the Nitro module (`preview: true`, Node presets only): what a Node preset's server
// build imports when the first preview request comes. Not a package export: the module's virtual module
// imports it by path

export { createPreviewFetch } from '../server/serve/preview-fetch'
