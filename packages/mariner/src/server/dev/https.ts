import fsp from 'node:fs/promises'
import https from 'node:https'
import type http from 'node:http'
import path from 'node:path'
import { listen } from '../utils/http'
import { reusableCertificate } from './certificate'
import { CERTIFICATE_DAYS, CERTIFICATE_PATH } from './defaults'

const KEY_SIZE = 2048

// subjectAltName types: 2 is DNS, 7 is IP
const DNS = 2 as const
const IP = 7 as const

/** A self-signed certificate for local development: private key and certificate, as one PEM string */
export async function createCertificate(name = 'example.org', domains: string[] = []): Promise<string> {
  // Loaded on demand: selfsigned and its X.509 libraries are most of the CLI's weight, and only --https needs them
  const { generate } = await import('selfsigned')
  const notBeforeDate = new Date()
  const notAfterDate = new Date(notBeforeDate)
  notAfterDate.setDate(notBeforeDate.getDate() + CERTIFICATE_DAYS)

  const { private: privateKey, cert } = await generate(
    [
      { name: 'commonName', value: name },
      { name: 'countryName', value: 'US' },
      { shortName: 'ST', value: 'Virginia' },
      { name: 'localityName', value: 'Blacksburg' },
      { name: 'organizationName', value: 'Test' },
      { shortName: 'OU', value: 'Test' },
    ],
    {
      keySize: KEY_SIZE,
      algorithm: 'sha256',
      notBeforeDate,
      notAfterDate,
      extensions: [
        {
          name: 'keyUsage',
          keyCertSign: true,
          digitalSignature: true,
          nonRepudiation: true,
          keyEncipherment: true,
          dataEncipherment: true,
        },
        { name: 'extKeyUsage', serverAuth: true, clientAuth: true, codeSigning: true, timeStamping: true },
        {
          name: 'subjectAltName',
          altNames: [
            ...['localhost', 'localhost.localdomain', 'lvh.me', '*.lvh.me', '[::1]'].map((value) => ({
              type: DNS,
              value,
            })),
            ...['127.0.0.1', 'fe80::1'].map((ip) => ({ type: IP, ip })),
            ...domains.map((value) => ({ type: DNS, value })),
          ],
        },
      ],
    },
  )

  return privateKey + cert
}

/**
 * The cached certificate while it is valid for more than `CERTIFICATE_RENEW_DAYS` days, by its own dates;
 * a new one when there is none, it expires soon or has expired, or the file holds no key and certificate
 */
const getCertificate = async () => {
  const cached = await fsp.readFile(CERTIFICATE_PATH, 'utf-8').catch(() => undefined)
  if (cached !== undefined && reusableCertificate(cached)) return cached

  const certificate = await createCertificate()
  await fsp.mkdir(path.dirname(CERTIFICATE_PATH), { recursive: true })
  await fsp.writeFile(CERTIFICATE_PATH, certificate)
  return certificate
}

/** Starts the HTTPS dev server with a self-signed certificate; resolves with it once it listens */
export const startHTTPSServer = async (
  handler: http.RequestListener,
  { port, hostname }: { port: number; hostname: string },
  /** What else the server is made with, and what it gets before it listens (`sail dev --proxy`'s WebSockets) */
  { options, before }: { options?: https.ServerOptions; before?: (server: https.Server) => void } = {},
) => {
  const certificate = await getCertificate()
  const server = https.createServer({ ...options, key: certificate, cert: certificate }, handler)
  before?.(server)
  await listen(server, port, hostname)
  return server
}
