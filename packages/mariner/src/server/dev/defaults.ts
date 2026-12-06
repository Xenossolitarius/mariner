import path from 'node:path'

export const DEV_SERVER_DEFAULTS = {
  hostname: 'localhost',
  port: 3000,
}

// HMR WebSocket ports: each dev server port gets its own block of 100 (one port per app), so
// servers started on different ports never collide. The blocks wrap around inside 10001–65535:
// a plain 10001 + (port - 3000) * 100 went past 65535 for any --port above 3555 (5173, 8080…)
// and below 1 under 2901, and Vite then failed to start.
const HMR_PORT_START = 10001
const HMR_PORTS_PER_SERVER = 100
const HMR_PORT_BLOCKS = Math.floor((65535 - HMR_PORT_START + 1) / HMR_PORTS_PER_SERVER)

/** The first HMR port of a dev server's block */
export const getHmrPortBase = (serverPort: number) => {
  const offset = serverPort - DEV_SERVER_DEFAULTS.port
  const block = ((offset % HMR_PORT_BLOCKS) + HMR_PORT_BLOCKS) % HMR_PORT_BLOCKS
  return HMR_PORT_START + block * HMR_PORTS_PER_SERVER
}

/** How long a `--https` certificate is valid */
export const CERTIFICATE_DAYS = 30

/** A cached certificate this close to its expiry date (or past it) is replaced by a new one */
export const CERTIFICATE_RENEW_DAYS = 2

/** The cached key and certificate (one PEM file), relative to the working directory */
export const CERTIFICATE_PATH = path.join('node_modules/.mariner', '_pem.key')
