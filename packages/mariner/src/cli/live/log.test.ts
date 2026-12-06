import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { PassThrough } from 'node:stream'
import { stripVTControlCharacters, styleText } from 'node:util'
import { labelColor, LABEL_COLORS } from '../ui'
import { createLivePrinter, describeEvent, sourceColor, timestamp } from './log'

/** A stream that records what is written; `tty` makes it a color terminal */
const stream = (tty: boolean) => {
  const output = Object.assign(new PassThrough(), tty ? { isTTY: true } : {})
  let text = ''
  output.on('data', (chunk: Buffer) => (text += chunk.toString()))
  return { output, text: () => text }
}

const at = new Date(2026, 11, 6, 12, 1, 3)

// Colors follow the stream, as they do without these set
beforeEach(() => {
  vi.stubEnv('FORCE_COLOR', undefined)
  vi.stubEnv('NO_COLOR', undefined)
})
afterEach(() => {
  vi.unstubAllEnvs()
})

const printer = (tty: boolean, labels = ['app1', 'tailwind-vue', '_shared', 'mariner']) => {
  const out = stream(tty)
  const err = stream(tty)
  return { out, err, print: createLivePrinter({ labels, stdout: out.output, stderr: err.output, now: () => at }) }
}

describe('timestamp', () => {
  it('is the local time, hours to seconds', () => {
    expect(timestamp(at)).toBe('12:01:03')
  })
})

describe('labelColor', () => {
  it('is the same for a name every time, from a palette without red and yellow', () => {
    expect(labelColor('app1')).toBe(labelColor('app1'))
    for (const name of ['app1', 'app2', 'shared', 'tailwind-vue', '_shared', 'x']) {
      expect(LABEL_COLORS).toContain(labelColor(name))
    }
    expect(LABEL_COLORS).not.toContain('red')
    expect(LABEL_COLORS).not.toContain('yellow')
    // Different names get different colors (these do)
    expect(new Set(['app1', 'app2', 'app3'].map(labelColor)).size).toBe(3)
  })

  it("is gray for the dev server's own lines", () => {
    expect(sourceColor('mariner')).toBe('gray')
    expect(sourceColor('app1')).toBe(labelColor('app1'))
  })
})

describe('createLivePrinter', () => {
  it('without colors: the time and the label, padded to the longest, then the plain text', () => {
    const { out, print } = printer(false)

    print.line({ source: 'app1', level: 'info', text: `${styleText('green', 'hmr update ')}/src/App.vue` })
    print.line({ source: '_shared', level: 'info', text: 'built vue@3 in 90 ms' })

    expect(out.text()).toBe(
      ['12:01:03 [app1]         hmr update /src/App.vue', '12:01:03 [_shared]      built vue@3 in 90 ms', ''].join(
        '\n',
      ),
    )
  })

  it('pads to the labels it is given later (the apps of a restart)', () => {
    const { out, print } = printer(false, ['app1', 'mariner'])

    print.line({ source: 'app1', level: 'info', text: 'a' })
    print.setLabels(['app1', 'a-longer-app', 'mariner'])
    print.line({ source: 'app1', level: 'info', text: 'b' })

    expect(out.text()).toBe('12:01:03 [app1]    a\n12:01:03 [app1]         b\n')
  })

  it('without colors: warnings and errors go to stderr, and say what they are', () => {
    const { out, err, print } = printer(false, ['app1'])

    print.line({ source: 'app1', level: 'warn', text: 'cargo failed' })
    print.line({ source: 'app1', level: 'error', text: 'Internal server error' })

    expect(out.text()).toBe('')
    expect(err.text()).toBe('12:01:03 [app1] warning: cargo failed\n12:01:03 [app1] error: Internal server error\n')
  })

  it("in a color terminal: the label in its source's color, warnings yellow, errors red", () => {
    const { out, err, print } = printer(true, ['app1'])
    const tty = { stream: out.output as unknown as NodeJS.WritableStream, validateStream: false }

    print.line({ source: 'app1', level: 'info', text: 'hmr update /src/App.vue' })
    print.line({ source: 'app1', level: 'warn', text: 'careful' })
    print.line({ source: 'app1', level: 'error', text: 'broken' })

    expect(out.text()).toBe(
      `${styleText('dim', '12:01:03', tty)} ${styleText(labelColor('app1'), '[app1]', tty)} hmr update /src/App.vue\n`,
    )
    expect(err.text()).toContain(styleText('yellow', 'careful', tty))
    expect(err.text()).toContain(styleText('red', 'broken', tty))
    expect(stripVTControlCharacters(err.text())).toBe('12:01:03 [app1] careful\n12:01:03 [app1] broken\n')
  })

  it('keeps the lines of a long message under its text', () => {
    const { err, print } = printer(false, ['app1'])

    print.line({ source: 'app1', level: 'error', text: 'Transform failed\n  1 | <template>\n    |  ^\n' })

    expect(err.text()).toBe(
      [
        '12:01:03 [app1] error: Transform failed',
        '                  1 | <template>',
        '                    |  ^',
        '',
      ].join('\n'),
    )
  })

  it('labels a shared fleet line with whatever source the server attributed it to', () => {
    const { out, print } = printer(false, ['app1', 'shared-vue'])

    print.event({ type: 'log', source: 'shared-vue', level: 'info', message: 'new dependencies optimized: pinia' })
    print.event({ type: 'log', source: 'app1', level: 'info', message: 'hmr update /app1/src/App.vue' })

    expect(out.text()).toBe(
      '12:01:03 [shared-vue] new dependencies optimized: pinia\n12:01:03 [app1]       hmr update /app1/src/App.vue\n',
    )
  })
})

describe('describeEvent', () => {
  it("puts each dev server event in the CLI's words, attributed to its source", () => {
    expect(describeEvent({ type: 'cargo', source: 'app1', ms: 42 })).toEqual({
      source: 'app1',
      level: 'info',
      text: 'cargo ran in 42 ms',
    })
    expect(describeEvent({ type: 'cargo', source: 'app1', ms: 3, error: 'API down' })).toEqual({
      source: 'app1',
      level: 'warn',
      text: 'cargo failed in 3 ms, useCargo() returns null: API down',
    })
    expect(
      describeEvent({ type: 'navigator-reload', source: 'shared', file: '/repo/playground/shared/navigator.ts' }),
    ).toEqual({ source: 'shared', level: 'info', text: "navigator.ts changed → reloading the other apps' pages" })
    expect(
      describeEvent({
        type: 'shared-build',
        source: '_shared',
        package: 'react@19',
        added: ['react/jsx-dev-runtime'],
        ms: 300,
        reload: true,
      }),
    ).toEqual({
      source: '_shared',
      level: 'info',
      text: 'built react@19 (react/jsx-dev-runtime) in 300 ms → reloading pages',
    })
    expect(
      describeEvent({ type: 'shared-error', source: '_shared', package: 'vue@3', message: 'not installed' }),
    ).toEqual({ source: '_shared', level: 'error', text: 'could not build vue@3: not installed' })
    const request = describeEvent({
      type: 'request',
      source: 'app1',
      method: 'GET',
      url: '/app1/navigator.js',
      target: '/navigator.ts',
      status: 200,
      ms: 4,
    })
    expect({ ...request, text: stripVTControlCharacters(request.text) }).toEqual({
      source: 'app1',
      level: 'info',
      text: 'GET /app1/navigator.js → /navigator.ts 200 4 ms',
    })
  })

  it('says what a types generation did in one line, labeled with its app; failures keep the last types', () => {
    const file = '.mariner/mariner.d.ts'
    expect(
      describeEvent({
        type: 'types',
        source: 'app1',
        apps: ['app1'],
        ms: 180,
        file,
        changed: '/repo/playground/app1/navigator.ts',
        failed: [],
      }),
    ).toEqual({ source: 'app1', level: 'info', text: 'navigator.ts changed → .mariner/mariner.d.ts updated in 180 ms' })

    // Only the line that says what went wrong: no "Build failed" header, no code frame
    const error =
      "Build failed with 1 error:\n\n[UNRESOLVED_IMPORT] Could not resolve './missing' in navigator.d.ts\n   ╭─[ navigator.d.ts:5:25 ]\n 5 │ import"
    expect(
      describeEvent({
        type: 'types',
        source: 'app1',
        apps: ['app1'],
        ms: 40,
        file: null,
        changed: '/repo/playground/app1/src/props.ts',
        failed: [{ app: 'app1', error }],
      }),
    ).toEqual({
      source: 'app1',
      level: 'warn',
      text: "props.ts changed → types not generated, the last ones kept: [UNRESOLVED_IMPORT] Could not resolve './missing' in navigator.d.ts",
    })

    // Several apps (t, or apps behind the file): the server's label, the apps named
    expect(
      describeEvent({
        type: 'types',
        source: 'mariner',
        apps: ['app1', 'app3', 'shared'],
        ms: 420,
        file,
        failed: [{ app: 'app3', error: 'TS2307' }],
      }),
    ).toEqual({
      source: 'mariner',
      level: 'warn',
      text: '.mariner/mariner.d.ts updated in 420 ms: app1, shared\napp3: types not generated, the last ones kept: TS2307',
    })
  })
})
