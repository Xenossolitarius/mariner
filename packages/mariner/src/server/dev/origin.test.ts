import { describe, it, expect } from 'vitest'
import type os from 'node:os'
import { bindsEveryInterface, devOrigin, networkAddress, normalizeOrigin } from './origin'

type Interfaces = ReturnType<typeof os.networkInterfaces>

const address = (family: 'IPv4' | 'IPv6', value: string, internal = false) =>
  ({ family, address: value, internal, netmask: '', mac: '', cidr: null }) as unknown as os.NetworkInterfaceInfo

/** A laptop: loopback, then Wi-Fi with an IPv6 address before its IPv4 one */
const LAPTOP: Interfaces = {
  lo0: [address('IPv4', '127.0.0.1', true), address('IPv6', '::1', true)],
  en0: [address('IPv6', 'fe80::1c2b:3a4d'), address('IPv4', '192.168.1.20')],
  utun0: [address('IPv4', '10.8.0.2')],
}
const OFFLINE: Interfaces = { lo0: [address('IPv4', '127.0.0.1', true)] }

describe('networkAddress', () => {
  it('is the first IPv4 address that is not internal', () => {
    expect(networkAddress(LAPTOP)).toBe('192.168.1.20')
    expect(networkAddress(OFFLINE)).toBeUndefined()
    expect(networkAddress({})).toBeUndefined()
  })
})

describe('bindsEveryInterface', () => {
  it('knows 0.0.0.0 and ::, not a host of its own', () => {
    for (const host of ['0.0.0.0', '::', '[::]', '0:0:0:0:0:0:0:0']) expect(bindsEveryInterface(host), host).toBe(true)
    for (const host of ['localhost', '127.0.0.1', '::1', '192.168.1.20'])
      expect(bindsEveryInterface(host), host).toBe(false)
  })
})

describe('devOrigin', () => {
  const at = (hostname: string, extra: { secure?: boolean; origin?: string; interfaces?: Interfaces } = {}) =>
    devOrigin({ hostname, port: 3000, secure: false, interfaces: LAPTOP, ...extra })

  it('is the hostname and port, http or https', () => {
    expect(at('localhost')).toBe('http://localhost:3000')
    expect(at('192.168.1.20', { secure: true })).toBe('https://192.168.1.20:3000')
    expect(at('::1')).toBe('http://[::1]:3000')
  })

  it("takes the machine's network address for a hostname that binds every interface", () => {
    expect(at('0.0.0.0')).toBe('http://192.168.1.20:3000')
    expect(at('::', { secure: true })).toBe('https://192.168.1.20:3000')
    // No network: the machine itself
    expect(at('0.0.0.0', { interfaces: OFFLINE })).toBe('http://localhost:3000')
  })

  it('takes --origin as it is given, whatever the hostname', () => {
    expect(at('0.0.0.0', { origin: 'https://dev.example.test/' })).toBe('https://dev.example.test')
    expect(at('localhost', { origin: 'http://192.168.1.30:8080' })).toBe('http://192.168.1.30:8080')
  })
})

describe('normalizeOrigin', () => {
  it('keeps the origin of an http(s) URL without a path', () => {
    expect(normalizeOrigin('http://192.168.1.20:3000/')).toBe('http://192.168.1.20:3000')
    expect(() => normalizeOrigin('ws://192.168.1.20:3000')).toThrow('not an http(s) origin')
    expect(() => normalizeOrigin('http://user:pass@x.test')).toThrow('only the protocol, host and port')
  })
})
