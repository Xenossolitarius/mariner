import { describe, it, expect } from 'vitest'
import type { BuildReport } from '../../server/build/events'
import { buildExitCode, checkPublicUrl, jsonReport } from './build'

const report = (ok: boolean): BuildReport => ({
  version: 1,
  ok,
  mode: 'production',
  ssr: false,
  rootBase: '',
  outDir: 'dist',
  threads: 1,
  ms: 500,
  apps: [],
  shared: { status: 'built', ms: 10, packages: [] },
  links: 'pinned',
  link: { status: 'linked', mode: 'pinned', pinned: 0, relinked: 0, apps: 0, packages: 0, ms: 1 },
  importMap: null,
  releases: null,
  warnings: [],
  totals: { apps: 0, built: 0, failed: 0, warnings: 0, errors: ok ? 0 : 1 },
})

describe('sail build --json', () => {
  it('prints the report as one JSON document, ending with a newline', () => {
    const text = jsonReport(report(true))
    expect(text.endsWith('}\n')).toBe(true)
    expect(JSON.parse(text)).toEqual(report(true))
  })

  it('exits 1 when anything failed', () => {
    expect(buildExitCode(report(true))).toBe(0)
    expect(buildExitCode(report(false))).toBe(1)
  })

  it('refuses a --public-url that is not an origin before building', () => {
    expect(() => checkPublicUrl('https://cdn.example.com')).not.toThrow()
    expect(() => checkPublicUrl('https://cdn.example.com/path')).toThrow()
  })
})
