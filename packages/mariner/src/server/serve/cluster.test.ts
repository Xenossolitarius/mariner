import { describe, it, expect, afterEach } from 'vitest'
import { CRASH_LIMIT, CRASH_WINDOW, restartDelay } from './cluster'
import { isServeWorker, SERVE_WORKER_ENV } from './cluster-env'

afterEach(() => {
  delete process.env[SERVE_WORKER_ENV]
})

describe('restartDelay (sail serve --workers)', () => {
  it('replaces a worker 100 ms after a death, twice as long for each other death in the window, 5 s at most', () => {
    const now = 1_000_000
    expect(restartDelay([now], now)).toBe(100)
    expect(restartDelay([now - 1000, now], now)).toBe(200)
    expect(restartDelay([now - 3000, now - 2000, now - 1000, now], now)).toBe(800)
    expect(restartDelay([1, 2, 3, 4, 5, 6], 6, { limit: 10 })).toBe(3200)
    expect(restartDelay([1, 2, 3, 4, 5, 6, 7, 8], 8, { limit: 10 })).toBe(5000)
  })

  it('forgets the deaths older than the window', () => {
    const now = 1_000_000
    const old = Array.from({ length: 20 }, (_, i) => now - CRASH_WINDOW - i)
    expect(restartDelay([...old, now], now)).toBe(100)
  })

  it('gives up past the limit within the window (a crash loop)', () => {
    const now = 1_000_000
    const deaths = Array.from({ length: CRASH_LIMIT }, (_, i) => now - i * 100)
    expect(restartDelay(deaths, now)).not.toBeNull()
    expect(restartDelay([...deaths, now], now)).toBeNull()
    expect(restartDelay([now - 2, now - 1, now], now, { limit: 2 })).toBeNull()
  })
})

describe('isServeWorker', () => {
  it('is a worker only with the variable set and an IPC channel to a primary', () => {
    expect(isServeWorker()).toBe(false)
    process.env[SERVE_WORKER_ENV] = '1'
    // Vitest's own workers may have a channel: the answer follows it
    expect(isServeWorker()).toBe(typeof process.send === 'function')
    process.env[SERVE_WORKER_ENV] = '0'
    expect(isServeWorker()).toBe(false)
  })
})
