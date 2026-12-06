import { X509Certificate } from 'node:crypto'
import { CERTIFICATE_RENEW_DAYS } from './defaults'

const DAY = 24 * 60 * 60 * 1000
const CERTIFICATE_PEM = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/
const PRIVATE_KEY_PEM = /-----BEGIN (?:RSA |EC )?PRIVATE KEY-----[\s\S]+?-----END (?:RSA |EC )?PRIVATE KEY-----/

/** When the certificate in a PEM file starts and stops being valid; undefined when it holds none */
export const certificateValidity = (pem: string): { from: number; to: number } | undefined => {
  const certificate = CERTIFICATE_PEM.exec(pem)?.[0]
  if (!certificate) return undefined
  try {
    const { validFrom, validTo } = new X509Certificate(certificate)
    const from = Date.parse(validFrom)
    const to = Date.parse(validTo)
    return Number.isNaN(from) || Number.isNaN(to) ? undefined : { from, to }
  } catch {
    return undefined
  }
}

/** Whether a valid certificate expires within the renewal window (or has expired) */
export const expiresSoon = (to: number, now = Date.now()) => to - now <= CERTIFICATE_RENEW_DAYS * DAY

/**
 * Whether `sail dev --https` uses the cached PEM file again: it holds a key and a certificate that is
 * valid now and for more than `CERTIFICATE_RENEW_DAYS` days more. By the certificate's own dates, not the
 * file's: a copied, touched or restored file says nothing about them
 */
export const reusableCertificate = (pem: string, now = Date.now()) => {
  const validity = certificateValidity(pem)
  return !!validity && PRIVATE_KEY_PEM.test(pem) && validity.from <= now && !expiresSoon(validity.to, now)
}
