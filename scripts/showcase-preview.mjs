#!/usr/bin/env node
/**
 * Serves the built docs site (docs/.vitepress/dist, with the showcase in it: `pnpm docs:build && pnpm showcase:build`)
 * under /mariner/ as GitHub Pages does, to check the showcase locally: `pnpm showcase:preview [port]` (default 4190,
 * or PORT). A directory without its slash is redirected to it, then its index.html is served; `{path}.html` answers
 * `{path}`; anything else is the site's 404.html with status 404. No fallback to one page, as on GitHub Pages.
 * `--site <dir>` serves another site dir (`node scripts/build-showcase.mjs --site <dir>` writes one). The E2E tests
 * serve theirs with `createPagesServer` (packages/mariner/e2e/showcase-entry.ts)
 */
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const DOCS = path.resolve(import.meta.dirname, '../docs/.vitepress/dist')
/** The docs' base on GitHub Pages (docs/.vitepress/config.ts `base`) */
const SITE = '/mariner/'

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml',
}

const isFile = (file) => fs.statSync(file, { throwIfNoEntry: false })?.isFile() === true
const isDir = (file) => fs.statSync(file, { throwIfNoEntry: false })?.isDirectory() === true

const send = (response, status, file, method) => {
  const body = fs.readFileSync(file)
  response.writeHead(status, {
    'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream',
    'Content-Length': body.length,
    // GitHub Pages sends max-age=600; here every rebuild shows at once
    'Cache-Control': 'no-cache',
  })
  response.end(method === 'HEAD' ? undefined : body)
}

/**
 * The site in `root` under /mariner/, as GitHub Pages serves it: an `http.Server`, not listening yet
 *
 * @param {{ root: string }} options `root`: the site's dir (its `404.html` answers what it does not have)
 * @returns {http.Server}
 */
export const createPagesServer = ({ root }) =>
  http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    const method = request.method ?? 'GET'
    if (method !== 'GET' && method !== 'HEAD') {
      response.writeHead(405, { Allow: 'GET, HEAD' }).end()
      return
    }
    if (url.pathname === '/' || url.pathname === SITE.slice(0, -1)) {
      response.writeHead(301, { Location: `${SITE}${url.search}` }).end()
      return
    }
    let pathname
    try {
      pathname = decodeURIComponent(url.pathname)
    } catch {
      pathname = ''
    }
    const notFound = () => send(response, 404, path.join(root, '404.html'), method)
    if (!pathname.startsWith(SITE)) {
      response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found (the site is /mariner/)')
      return
    }
    const file = path.join(root, pathname.slice(SITE.length))
    if (file !== root && !file.startsWith(`${root}${path.sep}`)) return notFound()
    if (isDir(file)) {
      if (!pathname.endsWith('/')) {
        response.writeHead(301, { Location: `${url.pathname}/${url.search}` }).end()
        return
      }
      const index = path.join(file, 'index.html')
      return isFile(index) ? send(response, 200, index, method) : notFound()
    }
    if (isFile(file)) return send(response, 200, file, method)
    if (isFile(`${file}.html`)) return send(response, 200, `${file}.html`, method)
    return notFound()
  })

// Run as a script (not imported): pnpm showcase:preview [--site <dir>] [port]
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const siteAt = args.indexOf('--site')
  const site = siteAt === -1 ? null : args.splice(siteAt, 2)[1]
  const root = site ? path.resolve(site) : DOCS
  const port = Number(args[0] ?? process.env.PORT ?? 4190)

  if (site) {
    if (!fs.existsSync(path.join(root, 'showcase/index.html'))) {
      console.error(`✖ No showcase in ${site}: node scripts/build-showcase.mjs --site ${site} writes it`)
      process.exit(1)
    }
  } else {
    if (!fs.existsSync(path.join(root, 'index.html'))) {
      console.error('✖ No docs/.vitepress/dist: run pnpm docs:build and pnpm showcase:build first')
      process.exit(1)
    }
    if (!fs.existsSync(path.join(root, 'showcase/index.html')))
      console.warn('▲ No showcase in docs/.vitepress/dist: pnpm showcase:build writes it')
  }

  createPagesServer({ root }).listen(port, () => {
    console.log(`Serving ${site ?? 'docs/.vitepress/dist'} as GitHub Pages would: http://localhost:${port}${SITE}`)
    console.log(`The showcase: http://localhost:${port}${SITE}showcase/`)
  })
}
