import forge from 'node-forge'
import fsp from 'node:fs/promises'
import https from 'node:https'
import type http from 'node:http'
import path from 'node:path'
import { listen } from '../utils/http'

const CERTIFICATE_DAYS = 30
const KEY_SIZE = 2048

/** A certificate serial number must be positive: clear the sign bit of the first hex digit */
const toPositiveHex = (hex: string) => {
  const firstDigit = parseInt(hex[0], 16)
  return firstDigit < 8 ? hex : `${firstDigit - 8}${hex.substring(1)}`
}

// subjectAltName types: 2 is DNS, 7 is IP
const DNS = 2
const IP = 7

/** A self-signed certificate for local development: private key and certificate, as one PEM string */
export function createCertificate(name = 'example.org', domains: string[] = []): string {
  const extensions = [
    {
      name: 'keyUsage',
      keyCertSign: true,
      digitalSignature: true,
      nonRepudiation: true,
      keyEncipherment: true,
      dataEncipherment: true,
    },
    {
      name: 'extKeyUsage',
      serverAuth: true,
      clientAuth: true,
      codeSigning: true,
      timeStamping: true,
    },
    {
      name: 'subjectAltName',
      altNames: [
        ...['localhost', 'localhost.localdomain', 'lvh.me', '*.lvh.me', '[::1]'].map((value) => ({ type: DNS, value })),
        ...['127.0.0.1', 'fe80::1'].map((ip) => ({ type: IP, ip })),
        ...domains.map((value) => ({ type: DNS, value })),
      ],
    },
  ]

  const attrs = [
    { name: 'commonName', value: name },
    { name: 'countryName', value: 'US' },
    { shortName: 'ST', value: 'Virginia' },
    { name: 'localityName', value: 'Blacksburg' },
    { name: 'organizationName', value: 'Test' },
    { shortName: 'OU', value: 'Test' },
  ]

  const keyPair = forge.pki.rsa.generateKeyPair(KEY_SIZE)
  const cert = forge.pki.createCertificate()
  cert.serialNumber = toPositiveHex(forge.util.bytesToHex(forge.random.getBytesSync(9)))
  cert.validity.notBefore = new Date()
  cert.validity.notAfter = new Date()
  cert.validity.notAfter.setDate(cert.validity.notBefore.getDate() + CERTIFICATE_DAYS)
  cert.setSubject(attrs)
  cert.setIssuer(attrs)
  cert.publicKey = keyPair.publicKey
  cert.setExtensions(extensions)
  cert.sign(keyPair.privateKey, forge.md.sha256.create())

  return forge.pki.privateKeyToPem(keyPair.privateKey) + forge.pki.certificateToPem(cert)
}

const CERTIFICATE_DIR = 'node_modules/.mariner'
const CERTIFICATE_PATH = path.join(CERTIFICATE_DIR, '_pem.key')

/** The cached certificate, or a new one when there is none or it is about to expire */
const getCertificate = async () => {
  try {
    const stat = await fsp.stat(CERTIFICATE_PATH)
    if (Date.now() - stat.ctime.valueOf() <= CERTIFICATE_DAYS * 24 * 60 * 60 * 1000) {
      return await fsp.readFile(CERTIFICATE_PATH, 'utf-8')
    }
  } catch {
    // No cached certificate
  }

  const certificate = createCertificate()
  await fsp.mkdir(CERTIFICATE_DIR, { recursive: true })
  await fsp.writeFile(CERTIFICATE_PATH, certificate)
  return certificate
}

/** Starts the HTTPS dev server with a self-signed certificate; resolves once it listens */
export const startHTTPSServer = async (
  handler: http.RequestListener,
  { port, hostname }: { port: number; hostname: string },
) => {
  const certificate = await getCertificate()
  const server = https.createServer({ key: certificate, cert: certificate }, handler)
  await listen(server, port, hostname)
}
