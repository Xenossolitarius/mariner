import type { MarinerUserConfig } from '../../config'
import { prerenderEntries } from '../../config/ssr-prerender'
import { FILES } from '../../constants'
import { keptResult, PRERENDER_TIMEOUT, prerenderedHtml, prerenderInput, propsProblem } from '../prerender/rendered'
import { describeError } from '../render/page'
import type { DevRenderer } from './render'

// The files `sail build --prerender` writes (`{app}/prerendered/{name}.html` and `.json`, server rendering,
// experimental), in `sail dev`: rendered from the app's sources when a page asks for one, so a page that includes them
// by URL is the same page in development

/** A prerendered file's URL below its app's: the render's name and which of its two files */
const FILE = new RegExp(`^/${FILES.prerenderedDir}/([A-Za-z0-9][\\w.-]*)\\.(html|json)$`)

export type PrerenderedFile = { name: string; extension: 'html' | 'json' }

/** The prerendered file a path below an app's URL names, or undefined */
export const prerenderedFile = (pathname: string): PrerenderedFile | undefined => {
  const [, name, extension] = FILE.exec(pathname) ?? []
  return name === undefined ? undefined : { name, extension: extension as PrerenderedFile['extension'] }
}

export const NO_SUCH_RENDER = (app: string, name: string, names: string[]) =>
  `${app} has no prerendered ${name}: its mariner.config (ssr: { prerender }) lists ${names.join(', ') || 'none'}`

export type PrerenderedAnswer = { status: number; type: string; body: string }

const plain = (status: number, message: string): PrerenderedAnswer => ({
  status,
  type: 'text/plain; charset=utf-8',
  body: `${message}\n`,
})

/**
 * The file of an `ssr` app's render, as the build writes it but for what dev serves otherwise (its module, its
 * stylesheets): its list read now (a config's function is called), the app rendered once. `404` for a name the list
 * has not, `500` with why for a list or a render that failed (`onError` too)
 */
export const answerPrerendered = async (options: {
  app: string
  file: PrerenderedFile
  config: MarinerUserConfig | undefined
  renderer: Pick<DevRenderer, 'renderIslands'>
  /** `--prerender-base`: the path the pages are under */
  base?: string
  onError: (message: string) => void
}): Promise<PrerenderedAnswer> => {
  const { app, file, config, renderer, base = '' } = options
  const failed = (error: string) => {
    options.onError(`${FILES.prerenderedDir}/${file.name}.${file.extension}: ${error}`)
    return plain(500, `${app}: ${error}`)
  }
  try {
    const entries = (await prerenderEntries(config ?? {})) ?? []
    const entry = entries.find((one) => one.name === file.name)
    if (!entry) {
      const names = entries.map((one) => one.name)
      return plain(404, NO_SUCH_RENDER(app, file.name, names))
    }
    const problem = propsProblem(entry)
    if (problem !== undefined) return failed(problem)
    const result = await renderer.renderIslands(prerenderInput(app, entry, { base }), { timeout: PRERENDER_TIMEOUT })
    const [island] = result.islands
    if (!island || island.html === undefined) return failed(island?.error ?? 'it rendered nothing')
    const kept = keptResult(entry, result)
    return file.extension === 'html'
      ? { status: 200, type: 'text/html; charset=utf-8', body: prerenderedHtml(kept) }
      : { status: 200, type: 'application/json; charset=utf-8', body: `${JSON.stringify(kept)}\n` }
  } catch (error) {
    return failed(describeError(error))
  }
}
