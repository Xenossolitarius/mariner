import { describe, it, expect } from 'vitest'
import { styleText } from 'node:util'
import type { DevEvent } from './events'
import { createDevLogger, fleetSource } from './logger'

const capture = () => {
  const events: DevEvent[] = []
  return { events, emit: (event: DevEvent) => events.push(event) }
}

describe('createDevLogger', () => {
  it('reports every line as a log event of its source, at its level, without timestamps', () => {
    const { events, emit } = capture()
    const logger = createDevLogger('app1', emit)

    logger.info('hmr update /src/App.vue', { timestamp: true, clear: true })
    logger.warn('careful', { timestamp: true })
    logger.error('broken', { error: new Error('broken') })

    expect(events).toEqual([
      { type: 'log', source: 'app1', level: 'info', message: 'hmr update /src/App.vue' },
      { type: 'log', source: 'app1', level: 'warn', message: 'careful' },
      { type: 'log', source: 'app1', level: 'error', message: 'broken' },
    ])
  })

  it("keeps Vite's level threshold, warnOnce and the errors it logged", () => {
    const { events, emit } = capture()
    const logger = createDevLogger('_shared', emit, 'warn')
    const error = new Error('x')

    logger.info('vite v8 building for development...')
    logger.warnOnce('deprecated option')
    logger.warnOnce('deprecated option')
    logger.error('failed', { error })

    expect(events.map((event) => event.type === 'log' && event.message)).toEqual(['deprecated option', 'failed'])
    expect(logger.hasWarned).toBe(true)
    expect(logger.hasErrorLogged(error)).toBe(true)
    expect(logger.hasErrorLogged(new Error('y'))).toBe(false)
  })

  it("drops Vite's empty spacing lines, and never clears the screen", () => {
    const { events, emit } = capture()
    const logger = createDevLogger('app1', emit)

    logger.info('')
    logger.info('  \n')
    logger.clearScreen('info')

    expect(events).toEqual([])
  })

  it("names an environment other than the browser's, as Vite does", () => {
    const { events, emit } = capture()
    const logger = createDevLogger('app1', emit)

    logger.info('hmr update /src/App.vue', { environment: styleText('cyan', '(client)') })
    logger.info('page reload src/server.ts', { environment: '(ssr)' })

    expect(events.map((event) => event.type === 'log' && event.message)).toEqual([
      'hmr update /src/App.vue',
      '(ssr) page reload src/server.ts',
    ])
  })

  it("attributes each line with the source function, on the line's text without colors", () => {
    const { events, emit } = capture()
    const logger = createDevLogger((message) => (message.includes('/app1/') ? 'app1' : 'shared-vue'), emit)

    logger.info(`${styleText('green', 'hmr update ')}${styleText('dim', '/app1/src/App.vue')}`)
    logger.info('optimized dependencies changed. reloading')

    expect(events.map((event) => event.source)).toEqual(['app1', 'shared-vue'])
  })
})

describe('fleetSource', () => {
  const root = '/repo/playground'
  const source = fleetSource('shared-vue', root, [
    { name: 'app1', root: '/repo/playground/app1' },
    { name: 'tailwind-vue', root: '/repo/playground/tailwind-vue' },
    { name: 'shared', root: '/repo/playground/shared' },
  ])

  it("names the app whose files the line names: a path from the fleet's root, absolute, or a URL", () => {
    expect(source('hmr update /app1/src/App.vue')).toBe('app1')
    expect(source('page reload tailwind-vue/navigator.ts')).toBe('tailwind-vue')
    expect(source('Internal server error: /repo/playground/shared/src/store.ts: Unexpected token')).toBe('shared')
    expect(source('Failed to load /_fleet/shared-vue/app1/src/main.ts')).toBe('app1')
    expect(source('hmr update /app1/src/App.vue, /app1/src/style.css')).toBe('app1')
  })

  it('gives the fleet the lines that name no app, or an app only as part of a name', () => {
    expect(source('✨ new dependencies optimized: pinia')).toBe('shared-vue')
    expect(source('page reload app10/navigator.ts')).toBe('shared-vue')
    expect(source('hmr update /xapp1/src/App.vue')).toBe('shared-vue')
    expect(source('navigator:app1 is external')).toBe('shared-vue')
  })

  it('names the deepest app when one is inside another, and the app at the root takes the rest', () => {
    const nested = fleetSource('fleet', '/repo/apps/host', [
      { name: 'host', root: '/repo/apps/host' },
      { name: 'widget', root: '/repo/apps/host/widgets/widget' },
    ])
    expect(nested('hmr update /widgets/widget/src/A.vue')).toBe('widget')
    expect(nested('hmr update /src/main.ts')).toBe('host')
  })

  it('reads paths with backslashes (Windows) too', () => {
    expect(source('Internal server error: C:\\repo\\playground\\app1\\src\\App.vue')).toBe('app1')
  })
})
