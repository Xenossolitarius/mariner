import fs from 'node:fs'
import path from 'node:path'
import type { Plugin } from 'vite'
import type { MarinerProject } from '../../setup/setup'

/**
 * A shared fleet runs from its apps' common root, which has no `public/` dir of its own: a
 * root-relative URL (`/vite.svg`) resolves to the file in the importing app's `public/` dir, or in
 * any app's when the importer is in none. Dev serves the file, a build emits it as an asset.
 */
export const resolveFleetPublicAssets = (projects: MarinerProject[]): Plugin => {
  // Longest root first, for nested apps
  const apps = [...projects]
    .sort((a, b) => b.root.length - a.root.length)
    .map((project) => ({ root: project.root, publicDir: path.join(project.root, 'public') }))

  return {
    name: 'mariner-resolve-fleet-public-assets',
    enforce: 'pre',
    resolveId: {
      // Root-relative paths, not Vite's own (/@vite/client, /@id/…, /@fs/…)
      filter: { id: /^\/(?!@)/ },
      handler(id, importer) {
        if (id.includes('node_modules')) return null
        const queryAt = id.indexOf('?')
        const [file, query] = queryAt === -1 ? [id, ''] : [id.slice(0, queryAt), id.slice(queryAt)]
        // The importing app's own public dir first
        const own = importer ? apps.find((app) => importer.startsWith(app.root + path.sep)) : undefined
        const dirs = [...(own ? [own] : []), ...apps.filter((app) => app !== own)].map((app) => app.publicDir)
        const found = dirs.map((dir) => path.join(dir, file)).find((candidate) => fs.existsSync(candidate))
        return found ? `${found}${query}` : null
      },
    },
  }
}
