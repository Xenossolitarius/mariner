// A stand-in render endpoint streaming NDJSON as `sail serve --render` does: the start line (each app's stylesheet,
// after the largest `props.startDelay` of the call's islands, in ms; none at all when an island has `props.noStart`),
// one line per app as it finishes (its delay: the island's `props.delay`, in ms; `props.fail` an island that failed to
// render, with no HTML), then the end line. An app line's `head` is `<meta name="{app}-state">`. The app `broken` ends
// the stream without its end line (and answers 500 when it is the call's only app).
import http from 'node:http'

const port = Number(process.argv[2] ?? 4960)
const wait = (ms) => new Promise((done) => setTimeout(done, ms))
const read = (request) =>
  new Promise((done) => {
    let text = ''
    request.on('data', (chunk) => (text += chunk))
    request.on('end', () => done(JSON.parse(text || '{}')))
  })

http
  .createServer(async (request, response) => {
    const input = await read(request)
    const apps = new Map()
    for (const island of input.islands ?? []) {
      const list = apps.get(island.app) ?? []
      list.push(island)
      apps.set(island.app, list)
    }
    if (apps.size === 1 && apps.has('broken')) return response.writeHead(500).end('broken')
    response.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' })
    const islands = input.islands ?? []
    if (!islands.some((island) => island.props?.noStart)) {
      await wait(Math.max(0, ...islands.map((island) => island.props?.startDelay ?? 0)))
      const head = [...apps.keys()]
        .filter((app) => app !== 'broken')
        .map((app) => `<link rel="stylesheet" href="/mfe/${app}/style.css" data-mariner-css="${app}">`)
        .join('\n')
      response.write(JSON.stringify({ type: 'start', head }) + '\n')
    }
    let broken = false
    await Promise.all(
      [...apps].map(async ([app, islands]) => {
        if (app === 'broken') return void (broken = true)
        await wait(Math.max(...islands.map((island) => island.props?.delay ?? 0)))
        const results = islands.map((island) =>
          island.props?.fail
            ? { app, id: island.id, error: 'it threw', attributes: { src: `/mfe/${app}/navigator.js` } }
            : { app, id: island.id, html: `<p>${app}</p>`, attributes: { src: `/mfe/${app}/navigator.js`, ssr: '' } },
        )
        const head = `<meta name="${app}-state">`
        const templates = results
          .map(
            (result) =>
              `<template data-mariner-island="${result.id}" src="${result.attributes.src}"${result.html ? ' ssr' : ''}>` +
              `${result.html ?? ''}</template>`,
          )
          .join('')
        const line = {
          type: 'app',
          app,
          islands: results,
          head,
          markup: `<template data-mariner-result="${app}">${head}${templates}</template><mariner-swap hidden></mariner-swap>`,
        }
        response.write(JSON.stringify(line) + '\n')
      }),
    )
    if (broken) return response.destroy()
    const cookies = input.seed ? [`mariner_seed=${input.seed}; Path=/; Max-Age=2592000; SameSite=Lax`] : []
    response.end(
      JSON.stringify({ type: 'end', context: `ctx-${[...apps.keys()].join('-')}`, cacheControl: 'no-store', cookies }) +
        '\n',
    )
  })
  .listen(port, '127.0.0.1', () => console.log(`stream endpoint on ${port}`))
