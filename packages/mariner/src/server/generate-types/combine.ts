import fs from 'node:fs/promises'
import path from 'node:path'
import { FILES, NAVIGATOR_MODULE_PREFIX } from '../../constants'

const INDEX_DTS = 'index.d.ts'

/** The app dirs the type workers wrote an `index.d.ts` into */
const findAppTypeDirs = async (typeDir: string) => {
  const apps: string[] = []
  for (const entry of await fs.readdir(typeDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    try {
      await fs.access(path.join(typeDir, entry.name, INDEX_DTS))
      apps.push(entry.name)
    } catch {
      // No declarations for this app
    }
  }
  return apps
}

/** An app's declarations as the body of `declare module 'navigator:<app>'`, indented */
const moduleBlock = (app: string, declarations: string) => {
  const body = declarations
    .replaceAll('declare ', '') // already inside a declare module
    .split('\n')
    .map((line) => '  ' + line)
    .join('\n')
  return `declare module '${NAVIGATOR_MODULE_PREFIX}${app}' {\n\n${body}\n}`
}

/**
 * Combines each app's `.mariner/<app>/index.d.ts` into `.mariner/mariner.d.ts`, then removes the app
 * dirs. `log` gets the outcome; resolves with the file and the apps in it (null when there were none)
 */
export const generateMarinerTypeFile = async (
  log: (message: string) => void = console.log,
): Promise<{ file: string; apps: string[] } | null> => {
  const typeDir = path.join(process.cwd(), FILES.typeDir)

  const apps = await findAppTypeDirs(typeDir)
  if (apps.length === 0) {
    log('Error: No types generated')
    return null
  }

  const blocks: string[] = []
  for (const app of apps) {
    blocks.push(moduleBlock(app, await fs.readFile(path.join(typeDir, app, INDEX_DTS), 'utf-8')))
  }
  const file = path.join(typeDir, FILES.typeFile)
  await fs.writeFile(file, blocks.join('\n'))

  for (const app of apps) {
    await fs.rm(path.join(typeDir, app), { recursive: true })
  }
  log('Mariner type file generated successfully.')
  return { file, apps }
}
