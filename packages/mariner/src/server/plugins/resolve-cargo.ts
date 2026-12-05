import type { Plugin } from 'vite'
import fs from 'node:fs'
import path from 'node:path'
import { FILES, CARGO_DATA_PREFIX, CARGO_VIRTUAL_MODULE, CARGO_RESOLVED_ID } from '../../constants'
import type { MarinerProject } from '../../setup'

const CARGO_EXTENSIONS = ['.ts', '.js']

const findCargoFile = (root: string): string | null => {
  for (const ext of CARGO_EXTENSIONS) {
    const cargoPath = path.join(root, `${FILES.cargo}${ext}`)
    if (fs.existsSync(cargoPath)) return cargoPath
  }
  return null
}

export const hasCargo = (root: string) => findCargoFile(root) !== null

export type ResolveCargoOptions = {
  projects: MarinerProject[]
  ssr?: boolean
  /** Base path the navigators are served from; SSR builds import cargo data from `/{rootBase}/{app}/cargo-data.js` */
  rootBase?: string
}

export function resolveCargo(options: ResolveCargoOptions): Plugin {
  // Build a map of project root → cargo file path
  const cargoMap = new Map<string, string>()
  for (const project of options.projects) {
    const cargoPath = findCargoFile(project.root)
    if (cargoPath) cargoMap.set(project.root, cargoPath)
  }

  const appByRoot = new Map(options.projects.map((project) => [project.root, project.mariner]))
  const rootBasePath = options.rootBase ? `/${options.rootBase}` : ''

  // Reverse map: normalized cargo file path → project root (for handleHotUpdate lookup)
  const cargoFileToRoot = new Map<string, string>()
  for (const [root, cargoPath] of cargoMap) {
    cargoFileToRoot.set(path.normalize(cargoPath), root)
  }

  return {
    name: 'mariner-resolve-cargo',

    resolveId(id) {
      if (id === CARGO_VIRTUAL_MODULE || id.startsWith(`${CARGO_VIRTUAL_MODULE}?`)) {
        return `${CARGO_RESOLVED_ID}${id.slice(CARGO_VIRTUAL_MODULE.length)}`
      }
      // SSR: the data is a separate module the serve server produces per request, so the
      // navigator itself stays an immutable, cacheable file
      if (id.startsWith(CARGO_DATA_PREFIX)) {
        return { id: `${rootBasePath}/${id.slice(CARGO_DATA_PREFIX.length)}/${FILES.cargoData}.js`, external: true }
      }
    },

    async load(id) {
      if (!id.startsWith(CARGO_RESOLVED_ID)) return null

      const params = new URLSearchParams(id.slice(CARGO_RESOLVED_ID.length))
      const root = params.get('root')
      if (!root) return 'export default null'

      const cargoPath = cargoMap.get(root)
      if (!cargoPath) return 'export default null'

      if (options.ssr) {
        return `export { default } from ${JSON.stringify(`${CARGO_DATA_PREFIX}${appByRoot.get(root)}`)}`
      }

      const timestamp = Date.now()
      const mod = await import(`${cargoPath}?t=${timestamp}`)
      const cargoFn = mod.cargo ?? mod.default
      if (typeof cargoFn !== 'function') return 'export default null'

      const data = await cargoFn()
      return `export default ${JSON.stringify(data)}`
    },

    handleHotUpdate({ file, server }) {
      const root = cargoFileToRoot.get(path.normalize(file))
      if (!root) return

      // Invalidate the virtual cargo module so it re-executes the cargo function on next load
      const virtualId = `${CARGO_RESOLVED_ID}?root=${encodeURIComponent(root)}`
      const mod = server.moduleGraph.getModuleById(virtualId)
      if (mod) {
        server.moduleGraph.invalidateModule(mod)
      }

      // Trigger full reload — cargo data is baked into the module at load time,
      // so the page must fully reload to re-fetch the updated data.
      server.ws.send({ type: 'full-reload' })
      return []
    },

    transform(code, id) {
      if (!code.includes('useCargo')) return null

      // Match useCargo() and useCargo<Type>() — type params are stripped later by TS transform
      const cargoCallPattern = /useCargo\s*(?:<[^>]*>\s*)?\(\s*\)/
      if (!cargoCallPattern.test(code)) return null

      // Find which project this file belongs to (strip ?vue query params for .vue files)
      const filePath = id.split('?')[0]
      const projectRoot = [...cargoMap.keys()].find((root) => filePath.startsWith(root))
      if (!projectRoot) return null

      const importId = `${CARGO_VIRTUAL_MODULE}?root=${encodeURIComponent(projectRoot)}`

      const importName = '__mariner_cargo__'
      const transformed = code.replace(/useCargo\s*(?:<[^>]*>\s*)?\(\s*\)/g, importName)
      const withImport = `import ${importName} from "${importId}";\n${transformed}`

      return { code: withImport, map: null }
    },
  }
}
