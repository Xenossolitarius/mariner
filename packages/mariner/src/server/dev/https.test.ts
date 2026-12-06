import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { X509Certificate, createPrivateKey } from 'node:crypto'
import { createCertificate, startHTTPSServer } from './https'

vi.mock('node:fs/promises', () => ({
  default: {
    stat: vi.fn(),
    readFile: vi.fn(),
    mkdir: vi.fn(),
    writeFile: vi.fn(),
  },
}))

vi.mock('node:https', () => ({
  default: {
    createServer: vi.fn().mockReturnValue({
      listen: vi.fn((_port: number, _host: string, cb: () => void) => cb()),
      once: vi.fn(),
      off: vi.fn(),
    }),
  },
}))

import fsp from 'node:fs/promises'
import https from 'node:https'

beforeEach(() => {
  vi.clearAllMocks()
})

const DAY = 24 * 60 * 60 * 1000

/** The PEM's private key and certificate */
const parse = (pem: string) => {
  const key = pem.slice(0, pem.indexOf('-----BEGIN CERTIFICATE-----'))
  const cert = new X509Certificate(pem.slice(key.length))
  return { key, cert }
}

describe('createCertificate', () => {
  it('returns a PEM private key (PKCS#8) and certificate in one string, the key matching the certificate', async () => {
    const pem = await createCertificate()

    expect(pem).toContain('-----BEGIN PRIVATE KEY-----')
    expect(pem).toContain('-----END PRIVATE KEY-----')
    expect(pem).toContain('-----BEGIN CERTIFICATE-----')
    expect(pem).toContain('-----END CERTIFICATE-----')
    const { key, cert } = parse(pem)
    expect(cert.checkPrivateKey(createPrivateKey(key))).toBe(true)
  })

  it('is valid for local hosts, self-signed, RSA 2048 with SHA-256, for 30 days', async () => {
    const { cert } = parse(await createCertificate())

    expect(cert.subjectAltName?.split(', ')).toEqual([
      'DNS:localhost',
      'DNS:localhost.localdomain',
      'DNS:lvh.me',
      'DNS:*.lvh.me',
      'DNS:[::1]',
      'IP Address:127.0.0.1',
      'IP Address:FE80:0:0:0:0:0:0:1',
    ])
    expect(cert.subject).toContain('CN=example.org')
    expect(cert.issuer).toBe(cert.subject)
    expect(cert.verify(cert.publicKey)).toBe(true)
    expect(cert.publicKey.asymmetricKeyDetails?.modulusLength).toBe(2048)
    expect(Math.round((cert.validToDate.valueOf() - cert.validFromDate.valueOf()) / DAY)).toBe(30)
    expect(cert.keyUsage).toEqual(expect.arrayContaining(['1.3.6.1.5.5.7.3.1']))
  })

  it('accepts a custom name and additional domains', async () => {
    const { cert } = parse(await createCertificate('my-domain.com', ['extra.com', 'another.org']))

    expect(cert.subject).toContain('CN=my-domain.com')
    expect(cert.subjectAltName).toContain('DNS:extra.com, DNS:another.org')
  })

  it('generates a different certificate on each call', async () => {
    expect(await createCertificate()).not.toBe(await createCertificate())
  })
})

describe('startHTTPSServer', () => {
  let cached: string

  beforeAll(async () => {
    cached = await createCertificate()
  })

  it('creates an HTTPS server with the cached certificate and listens', async () => {
    vi.mocked(fsp.readFile).mockResolvedValue(cached)

    const handler = vi.fn()

    await startHTTPSServer(handler as never, { port: 443, hostname: 'localhost' })

    expect(fsp.readFile).toHaveBeenCalledWith('node_modules/.mariner/_pem.key', 'utf-8')
    expect(fsp.writeFile).not.toHaveBeenCalled()
    expect(https.createServer).toHaveBeenCalledWith({ key: cached, cert: cached }, handler)

    const mockServer = vi.mocked(https.createServer).mock.results[0]!.value
    expect(mockServer.listen).toHaveBeenCalledWith(443, 'localhost', expect.any(Function))
  })

  it('replaces a cached certificate that expires within two days, by its own dates (not the file time)', async () => {
    vi.mocked(fsp.readFile).mockResolvedValue(cached)
    vi.mocked(fsp.mkdir).mockResolvedValue(undefined)
    vi.mocked(fsp.writeFile).mockResolvedValue(undefined)
    // 29 days on: the 30-day certificate has a day left
    vi.useFakeTimers({ now: Date.now() + 29 * DAY, toFake: ['Date'] })
    try {
      await startHTTPSServer(vi.fn() as never, { port: 443, hostname: 'localhost' })
    } finally {
      vi.useRealTimers()
    }

    expect(fsp.mkdir).toHaveBeenCalledWith('node_modules/.mariner', { recursive: true })
    expect(fsp.writeFile).toHaveBeenCalledWith('node_modules/.mariner/_pem.key', expect.stringContaining('PRIVATE KEY'))
    const pem = vi.mocked(fsp.writeFile).mock.calls[0]![1] as string
    expect(pem).not.toBe(cached)
    expect(https.createServer).toHaveBeenCalledWith({ key: pem, cert: pem }, expect.any(Function))
  })

  it('generates a new certificate when no cache exists, or it holds no certificate', async () => {
    vi.mocked(fsp.readFile).mockRejectedValueOnce(new Error('ENOENT')).mockResolvedValueOnce('not a certificate')
    vi.mocked(fsp.mkdir).mockResolvedValue(undefined)
    vi.mocked(fsp.writeFile).mockResolvedValue(undefined)

    await startHTTPSServer(vi.fn() as never, { port: 443, hostname: 'localhost' })
    await startHTTPSServer(vi.fn() as never, { port: 443, hostname: 'localhost' })

    expect(fsp.writeFile).toHaveBeenCalledTimes(2)
  })
})
