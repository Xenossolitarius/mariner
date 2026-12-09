// The proxy of the Nitro module (`proxy`: Mariner in front of the page, server rendering, experimental): what the
// server build imports when the first page comes, the serve handler's proxy part. Not a package export: the module's
// virtual module imports it by path. No imports of Node

export { createProxy } from '../server/proxy/handler-part'
