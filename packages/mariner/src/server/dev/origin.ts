import os from 'node:os'

/** Hostnames that bind every interface: the server listens on them, but no device reaches it by that name */
const EVERY_INTERFACE = new Set(['0.0.0.0', '::', '[::]', '0:0:0:0:0:0:0:0'])

export const bindsEveryInterface = (hostname: string) => EVERY_INTERFACE.has(hostname.trim())

/** The machine's address on its network: its first IPv4 address that is not internal (loopback) */
export const networkAddress = (interfaces: ReturnType<typeof os.networkInterfaces> = os.networkInterfaces()) => {
  for (const addresses of Object.values(interfaces)) {
    for (const address of addresses ?? []) {
      if (address.family === 'IPv4' && !address.internal) return address.address
    }
  }
  return undefined
}

/** A hostname as the host of a URL: an IPv6 address goes in brackets */
const urlHost = (hostname: string) => (hostname.includes(':') && !hostname.startsWith('[') ? `[${hostname}]` : hostname)

/**
 * `--origin`: where browsers reach the dev server, as an origin (`http://192.168.1.20:3000`). A URL with a
 * path, a query or another protocol is refused; a trailing slash is dropped
 */
export const normalizeOrigin = (value: string) => {
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    throw new Error(`${value} is not a URL: give an origin, such as http://192.168.1.20:3000`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`${value} is not an http(s) origin: give one such as http://192.168.1.20:3000`)
  }
  if (url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    throw new Error(`${value} has more than an origin: give only the protocol, host and port (${url.origin})`)
  }
  return url.origin
}

export type OriginOptions = {
  hostname: string
  port: number
  secure: boolean
  /** `--origin`: wins over what the hostname gives */
  origin?: string
  /** The machine's interfaces (tests pass their own) */
  interfaces?: ReturnType<typeof os.networkInterfaces>
}

/**
 * The origin every dev URL is built on: Vite's `server.origin` (imports of other apps and of shared
 * packages, Vite's asset URLs) and the URLs the dev console prints. `--origin` when given; else the
 * hostname, except one that binds every interface (`0.0.0.0`, `::`), which no other device can reach:
 * then the machine's network address (`localhost` without a network)
 */
export const devOrigin = ({ hostname, port, secure, origin, interfaces }: OriginOptions) => {
  if (origin) return normalizeOrigin(origin)
  const host = bindsEveryInterface(hostname) ? (networkAddress(interfaces) ?? 'localhost') : hostname
  return `${secure ? 'https' : 'http'}://${urlHost(host)}:${port}`
}
