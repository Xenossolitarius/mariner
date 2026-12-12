// The tunnel of a site's WebSockets in the Nitro module (`proxy`, experimental): what the server build of Node's own
// server imports when the first one comes (`websockets.ts`). Not a package export: the module's virtual module imports
// it by path

export { createUpgradeListener } from '../server/serve/upgrade'
