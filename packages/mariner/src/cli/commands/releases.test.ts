import { describe, it, expect, vi } from 'vitest'

vi.mock('../ui/terminal', () => ({ isInteractive: vi.fn(() => false) }))

import type { ReleasesReport } from '../../server/build/events'
import type { PruneReport } from '../../server/releases/prune'
import {
  NOTHING_TO_PRUNE,
  PRUNE_LIST,
  PRUNED,
  RELEASES_LIST,
  RELEASES_RECORDED,
  ROLLED_BACK,
  SHARED_ROLLED_BACK,
} from '../messages/releases'
import { buildRelease } from './build'
import { parseGrace, parseKeep } from './link'
import { parseReleaseId } from './options'
import { program } from 'commander'
import './index'
import { parseExpires, parseShare } from './releases'
import { sign } from '../releases/actions'
import { checkOverride } from '../../server/releases/signing'
import { CliError } from '../errors'

describe('the release options', () => {
  it('--release <id>: a release id (letters, digits, dot, dash, underscore; not "current")', () => {
    expect(parseReleaseId(' pr-123 ')).toBe('pr-123')
    expect(parseReleaseId('v1.4.0')).toBe('v1.4.0')
    expect(() => parseReleaseId('current')).toThrow()
    expect(() => parseReleaseId('a/b')).toThrow()
    expect(() => parseReleaseId('')).toThrow()
  })

  it('sail build records a release by default, live unless --no-promote; --no-release records none', () => {
    expect(buildRelease({})).toEqual({ promote: true })
    expect(buildRelease({ release: 'pr-1', promote: false })).toEqual({ id: 'pr-1', promote: false })
    expect(buildRelease({ release: false })).toBe(false)
  })

  it('--canary <percent>: 0 to 100, a % sign allowed', () => {
    expect(parseShare('25')).toBe(25)
    expect(parseShare('2.5%')).toBe(2.5)
    expect(parseShare('0')).toBe(0)
    expect(() => parseShare('101')).toThrow('A canary share is a percentage')
    expect(() => parseShare('-1')).toThrow()
    expect(() => parseShare('')).toThrow()
    expect(() => parseShare('half')).toThrow()
  })

  it('--keep <n> is at least 1; --grace <duration> reads 7d, 12h, 30m, 0', () => {
    expect(parseKeep('5')).toBe(5)
    expect(() => parseKeep('0')).toThrow('Keep is a whole number')
    expect(() => parseKeep('1.5')).toThrow()
    expect(parseGrace('12h')).toBe(12 * 3_600_000)
    expect(parseGrace('0')).toBe(0)
    expect(() => parseGrace('7')).toThrow('A grace period is a duration')
  })
})

describe('sail releases sign', () => {
  it('--expires <duration>: from a minute (30m, 12h, 7d)', () => {
    expect(parseExpires('2h')).toBe(7_200_000)
    expect(() => parseExpires('30s')).toThrow('Expected a duration from 1m')
    expect(() => parseExpires('soon')).toThrow()
  })

  it('takes its own --rootBase, --dist and --json after sign, not the releases list options', () => {
    const releasesCommand = program.commands.find((command) => command.name() === 'releases')!
    const signCommand = releasesCommand.commands.find((command) => command.name() === 'sign')!
    const argv = ['releases', 'sign', 'app1', 'pr-1', '--rootBase', 'mfe', '--dist', 'out', '--json', '--expires', '2h']

    // As commander dispatches: the program, then releases, then sign, each with what the one above left
    const atProgram = program.parseOptions(argv)
    expect(atProgram.operands).toEqual(['releases'])
    const atReleases = releasesCommand.parseOptions(atProgram.unknown)
    expect(atReleases.operands).toEqual(['sign'])
    expect(releasesCommand.opts().json).toBeUndefined()
    expect(releasesCommand.opts().rootBase).not.toBe('mfe')
    signCommand.parseOptions(atReleases.unknown)
    expect(signCommand.opts()).toMatchObject({ rootBase: 'mfe', dist: 'out', json: true, expires: 7_200_000 })
  })

  it('signs with SAIL_OVERRIDE_SECRET: the value sail serve checks, the header and the endpoint link', async () => {
    vi.stubEnv('SAIL_OVERRIDE_SECRET', '')
    const options = { rootBase: 'mfe', dist: 'no-such-dist', expires: 3_600_000, json: true as const }
    await expect(sign('app1', 'pr-123', options)).rejects.toBeInstanceOf(CliError)

    vi.stubEnv('SAIL_OVERRIDE_SECRET', 'secret')
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    try {
      const now = Date.UTC(2026, 11, 6)
      const signed = await sign('app1', 'pr-123', options, now)
      const value = signed.value.slice('app1@'.length)
      expect(checkOverride('secret', 'app1', value, now)).toEqual({ id: 'pr-123', expires: now / 1000 + 3600 })
      expect(signed.expires).toBe('2026-12-06T01:00:00.000Z')
      expect(signed.header).toBe(`Mariner-Release: app1@${value}`)
      expect(signed.endpoint).toBe(`/mfe/_mariner/override?app1=${encodeURIComponent(value)}&return=<page>`)
    } finally {
      write.mockRestore()
      vi.unstubAllEnvs()
    }
  })
})

describe('the release messages', () => {
  const report = (apps: ReleasesReport['apps'], promoted = true): ReleasesReport => ({
    status: 'recorded',
    promoted,
    apps,
    ms: 12,
  })
  const app = (name: string, id: string, recorded = true) => ({ name, id, recorded, live: true, previous: null })

  it("sail build's line names the releases it recorded, and the apps whose output did not change", () => {
    expect(RELEASES_RECORDED(report([app('app1', 'pr-1'), app('app2', 'pr-1'), app('app3', 'pr-1')]))).toBe(
      'released: pr-1 of 3 apps',
    )
    expect(RELEASES_RECORDED(report([app('app1', 'a'), app('app2', 'b', false)], false))).toBe(
      'recorded, not live: app1@a · 1 app unchanged',
    )
    const many = ['a', 'b', 'c', 'd'].map((name, i) => app(name, `r${i}`))
    expect(RELEASES_RECORDED(report(many))).toBe('released: 4 apps (sail releases lists them)')
  })

  it('sail releases lists each app newest first, the live one, a canary and a release that lacks files marked', () => {
    const text = RELEASES_LIST(
      {
        version: 1,
        apps: {
          app1: {
            current: 'v2',
            canary: { release: 'v3', share: 10 },
            releases: [
              { id: 'v3', at: '2026-12-03T10:00:00.000Z', entry: 'navigator-3.js', links: 'pinned' },
              {
                id: 'v2',
                at: '2026-12-02T10:00:00.000Z',
                live: '2026-12-02T10:00:00.000Z',
                entry: 'navigator-2.js',
                links: 'pinned',
              },
              {
                id: 'v1',
                at: '2026-12-01T10:00:00.000Z',
                live: '2026-12-01T10:00:00.000Z',
                entry: 'navigator-1.js',
                links: 'pinned',
              },
            ],
          },
        },
      },
      { 'app1@v1': ['app1/navigator-1.js'] },
    )
    expect(text.split('\n')).toEqual([
      'app1',
      '  ○ v3  2026-12-03 10:00 UTC  canary 10%, never live',
      '  ● v2  2026-12-02 10:00 UTC  live',
      '  ○ v1  2026-12-01 10:00 UTC  1 file missing',
    ])
  })

  it('names the shared releases a build recorded, and lists each package after the apps', () => {
    expect(
      RELEASES_RECORDED({
        ...report([app('app1', 'pr-1')]),
        shared: [
          { package: 'vue@3', id: 'pr-1', recorded: true, previous: 's0' },
          { package: 'pinia@3', id: 's0', recorded: false, previous: 's0' },
        ],
      }),
    ).toBe('released: app1@pr-1 · shared: vue@3 pr-1')
    const text = RELEASES_LIST(
      {
        version: 1,
        apps: {},
        shared: {
          'vue@3': {
            current: 's2',
            releases: [
              { id: 's2', at: '2026-12-02T10:00:00.000Z', live: '2026-12-02T10:00:00.000Z', packageVersion: '3.5.13' },
              { id: 'pr-1', at: '2026-12-01T10:00:00.000Z', live: '2026-12-01T10:00:00.000Z', packageVersion: '3.5.0' },
            ],
          },
        },
      },
      {},
      { 'vue@3': { 'pr-1': ['_shared/vue@3/index-Vvvvvvvv.js'] } },
    )
    expect(text.split('\n')).toEqual([
      'vue@3 (shared)',
      '  ● s2    3.5.13  2026-12-02 10:00 UTC  live',
      '  ○ pr-1  3.5.0   2026-12-01 10:00 UTC  1 file missing',
    ])
  })

  it('says what a rollback runs with: the shared packages of its build (--with-shared), or a package for every app', () => {
    expect(ROLLED_BACK('app1', 'v1', 'v2', null, ['vue@3 s1'])).toBe(
      'app1 is back on v1, with the shared packages of its build (vue@3 s1) (was v2)',
    )
    expect(ROLLED_BACK('app1', 'v1', 'v2', null)).toBe('app1 is back on v1 (was v2)')
    expect(SHARED_ROLLED_BACK('vue@3', 's1', 's2')).toBe(
      'vue@3 is back on s1 for every app (was s2) (the next sail build builds it from what is installed again)',
    )
  })

  it('sail link --prune says what it deleted (or would), what it kept and what waits for the grace period', () => {
    const prune: PruneReport = {
      dryRun: true,
      keep: 5,
      graceMs: 0,
      kept: [{ app: 'app1', id: 'v3', why: ['live'] }],
      releases: [{ app: 'app1', id: 'v1' }],
      sharedKept: [],
      sharedReleases: [],
      files: ['app1/navigator-11111111.js'],
      bytes: 2048,
      held: ['app1/chunk-2222aaaa.js'],
    }
    expect(PRUNED('dist', prune)).toBe(
      'Would delete from dist: 1 file (2.05 kB) · 1 release (kept 1 release; 1 file within the grace period)',
    )
    expect(PRUNED('dist', { ...prune, dryRun: false, held: [] })).toBe(
      'Deleted from dist: 1 file (2.05 kB) · 1 release (kept 1 release)',
    )
    expect(NOTHING_TO_PRUNE('dist', { ...prune, files: [], releases: [], held: [] })).toBe(
      'Nothing to delete in dist (kept 1 release)',
    )
    const shared = { ...prune, dryRun: false, held: [], sharedReleases: [{ package: 'vue@3', id: 's1' }] }
    expect(PRUNED('dist', shared)).toBe(
      'Deleted from dist: 1 file (2.05 kB) · 1 release · 1 shared release (kept 1 release)',
    )
    expect(PRUNE_LIST(shared).split('\n')).toEqual([
      '  - release app1@v1',
      '  - release vue@3 s1',
      '  - app1/navigator-11111111.js',
    ])
  })
})
