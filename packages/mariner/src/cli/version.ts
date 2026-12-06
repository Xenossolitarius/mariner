import { marinerPackage } from '../utils/package-root'

/** What the CLI reads from mariner-fe's own package.json */
export type CliPackage = {
  version: string
  /** Where the package is: its root folder */
  root: string
  engines?: { node?: string }
  peerDependencies?: Record<string, string>
}

/**
 * mariner-fe's own package.json, read at runtime instead of inlined at build time: the publish
 * workflow stamps the release tag into package.json after the build
 */
export const cliPackage = (): CliPackage => {
  const { root, json } = marinerPackage()
  return { version: json.version, root, engines: json.engines, peerDependencies: json.peerDependencies }
}

/** mariner-fe's own version */
export const cliVersion = (): string => cliPackage().version
