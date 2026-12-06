import { describe, it, expect, vi } from 'vitest'

vi.mock('../ui/terminal', () => ({ isInteractive: vi.fn(() => false) }))

import { stripVTControlCharacters } from 'node:util'
import { isInteractive } from '../ui/terminal'
import { CREATED_SUMMARY, type CreatedSummary } from './create'
import { DOCTOR_DONE } from './doctor'

const summary: CreatedSummary = {
  name: 'shop',
  folder: 'playground/shop',
  kind: 'React · TypeScript',
  files: ['package.json', 'navigator.ts'],
  fleet: 'fleet.config.json: shop joins standalone',
  next: ['pnpm install', 'sail dev -n shop'],
  line: 'sail create shop --framework react --fleet standalone --yes',
}

describe('CREATED_SUMMARY', () => {
  it('plain: what was created, the fleet, what to run next, the command line without prompts', () => {
    expect(CREATED_SUMMARY(summary)).toBe(
      [
        'Created playground/shop (React · TypeScript): package.json, navigator.ts',
        'fleet.config.json: shop joins standalone',
        'Next: pnpm install, then sail dev -n shop',
        'Without prompts: sail create shop --framework react --fleet standalone --yes',
      ].join('\n'),
    )
    expect(CREATED_SUMMARY({ ...summary, fleet: undefined, line: undefined }).split('\n')).toHaveLength(2)
  })

  it('in a terminal: a box titled with the app, the files, next steps', () => {
    vi.mocked(isInteractive).mockReturnValue(true)
    const box = stripVTControlCharacters(CREATED_SUMMARY(summary))
    vi.mocked(isInteractive).mockReturnValue(false)

    expect(box.split('\n')[0]).toMatch(/ shop /)
    for (const line of [
      '+ package.json',
      '+ navigator.ts',
      'fleet.config.json: shop joins standalone',
      'pnpm install',
    ]) {
      expect(box).toContain(line)
    }
    expect(box).toContain('Without prompts:')
    expect(box).toContain('sail create shop --framework react --fleet standalone --yes')
  })
})

describe('DOCTOR_DONE', () => {
  it('counts problems and warnings', () => {
    expect(DOCTOR_DONE({ ok: 5, warn: 0, fail: 0, skip: 1 })).toBe('No problems')
    expect(DOCTOR_DONE({ ok: 5, warn: 2, fail: 0, skip: 0 })).toBe('No problems · 2 warnings')
    expect(DOCTOR_DONE({ ok: 5, warn: 1, fail: 2, skip: 0 })).toBe('2 problems · 1 warning')
  })
})
