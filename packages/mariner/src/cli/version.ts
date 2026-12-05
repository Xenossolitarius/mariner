import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// mariner-fe's own version, read at runtime instead of inlined at build time: the publish workflow
// stamps the release tag into package.json after the build. This file (src/cli/) and the bundle it
// ends up in (dist/cli/index.mjs) both sit two levels below the package root.
export const cliVersion = (): string => {
  const packageJsonPath = resolve(dirname(fileURLToPath(import.meta.url)), '../../package.json')
  return (JSON.parse(readFileSync(packageJsonPath, 'utf-8')) as { version: string }).version
}
