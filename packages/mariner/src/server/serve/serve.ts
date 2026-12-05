import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { FILES } from '../../constants'
import type { AppManifest } from '../build/navigator-output'
import type { SharedManifest } from '../shared/types'

export type AppBundle = {
  name: string
  cargoPath: string | null
  manifest: AppManifest | null
}

export type ServeOptions = {
  distDir: string
  rootBase: string
  port: number
  hostname: string
}

const readJson = <T>(file: string): T | null => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8')) as T
  } catch {
    return null
  }
}

export const loadAppBundles = (distDir: string): AppBundle[] => {
  const entries = fs.readdirSync(distDir, { withFileTypes: true })
  const bundles: AppBundle[] = []

  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const navigatorPath = path.join(distDir, entry.name, `${FILES.navigator}.js`)
    if (!fs.existsSync(navigatorPath)) continue

    const cargoPath = path.join(distDir, entry.name, `${FILES.cargo}.js`)
    bundles.push({
      name: entry.name,
      cargoPath: fs.existsSync(cargoPath) ? cargoPath : null,
      manifest: readJson<AppManifest>(path.join(distDir, entry.name, FILES.manifest)),
    })
  }

  return bundles
}

const runCargo = async (cargoPath: string): Promise<unknown> => {
  const mod = await import(`${cargoPath}?t=${Date.now()}`)
  const cargoFn = mod.cargo ?? mod.default
  if (typeof cargoFn !== 'function') return null
  return cargoFn()
}

const JS = 'application/javascript; charset=utf-8'
export const MIME_TYPES: Record<string, string> = {
  '.js': JS,
  '.mjs': JS,
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.bmp': 'image/bmp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.eot': 'application/vnd.ms-fontobject',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.aac': 'audio/aac',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
}

/** Content-hashed files never change, so browsers and CDNs may keep them forever */
export const CACHE_IMMUTABLE = 'public, max-age=31536000, immutable'
/** Pointers (navigator.js), import maps and everything else: always revalidate */
export const CACHE_REVALIDATE = 'no-cache'

export type ServeHandler = (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void>

/** Absolute paths of the immutable files listed by the app and shared-dependency manifests */
const collectImmutableFiles = (distRoot: string, bundles: AppBundle[]) => {
  const immutable = new Set<string>()
  for (const bundle of bundles) {
    for (const file of bundle.manifest?.files ?? []) immutable.add(path.resolve(distRoot, bundle.name, file))
  }
  const sharedDir = path.join(distRoot, FILES.sharedDir)
  const shared = readJson<SharedManifest>(path.join(sharedDir, FILES.sharedManifest))
  for (const file of shared?.files ?? []) immutable.add(path.resolve(sharedDir, file))
  return immutable
}

export const createServeHandler = (bundles: AppBundle[], options: ServeOptions): ServeHandler => {
  const rootBasePath = options.rootBase ? `/${options.rootBase}` : ''
  const distRoot = path.resolve(options.distDir)
  const immutable = collectImmutableFiles(distRoot, bundles)

  const cargoRoutes = new Map<string, string>()
  for (const bundle of bundles) {
    if (bundle.cargoPath) cargoRoutes.set(`${rootBasePath}/${bundle.name}/${FILES.cargoData}.js`, bundle.cargoPath)
  }

  return async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Methods', '*')
    res.setHeader('Access-Control-Allow-Headers', '*')
    if (req.method === 'OPTIONS') {
      res.writeHead(204).end()
      return
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end()
      return
    }

    let pathname: string
    try {
      pathname = decodeURIComponent(new URL(req.url || '/', 'http://localhost').pathname)
    } catch {
      res.writeHead(400).end()
      return
    }

    // SSR cargo: run the app's cargo function for this request and return it as a module
    const cargoPath = cargoRoutes.get(pathname)
    if (cargoPath) {
      let data: unknown = null
      try {
        data = (await runCargo(cargoPath)) ?? null
      } catch {
        // Cargo failed — the navigator receives null
      }
      res.setHeader('Content-Type', JS)
      res.setHeader('Cache-Control', 'no-store')
      res.writeHead(200).end(req.method === 'HEAD' ? undefined : `export default ${JSON.stringify(data)};\n`)
      return
    }

    if (!pathname.startsWith(`${rootBasePath}/`)) {
      res.writeHead(404).end()
      return
    }

    // Resolve inside dist only: a request like /app1/../../etc/passwd must not escape it
    const filePath = path.resolve(distRoot, `.${pathname.slice(rootBasePath.length)}`)
    if (!filePath.startsWith(distRoot + path.sep)) {
      res.writeHead(404).end()
      return
    }

    let content: Buffer
    try {
      if (!fs.statSync(filePath).isFile()) throw new Error('not a file')
      content = fs.readFileSync(filePath)
    } catch {
      res.writeHead(404).end()
      return
    }

    res.setHeader('Content-Type', MIME_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream')
    res.setHeader('Cache-Control', immutable.has(filePath) ? CACHE_IMMUTABLE : CACHE_REVALIDATE)
    res.writeHead(200).end(req.method === 'HEAD' ? undefined : content)
  }
}

export const createServeServer = (options: ServeOptions) => {
  const bundles = loadAppBundles(options.distDir)
  const handler = createServeHandler(bundles, options)
  const server = http.createServer(handler)
  server.listen(options.port, options.hostname)
  return { server, bundles }
}
