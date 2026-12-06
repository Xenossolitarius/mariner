import { describe, it, expect, vi } from 'vitest'
import os from 'node:os'
import type { MarinerProject } from '../setup'
import { answerTask, poolSize, withoutConfigs, type WorkerMessage } from './worker-pool'

describe('answerTask', () => {
  it("posts the task's events, then its answer", async () => {
    const posted: WorkerMessage[] = []
    await answerTask(
      async (emit) => {
        emit({ type: 'log', message: 'building' })
        emit({ type: 'cargo', ms: 3 })
      },
      (message) => posted.push(message),
    )
    expect(posted).toEqual([
      { event: { type: 'log', message: 'building' } },
      { event: { type: 'cargo', ms: 3 } },
      { done: true },
    ])
  })

  it('answers with the error when the task throws (the worker lives on)', async () => {
    const posted: WorkerMessage[] = []
    await answerTask(
      async () => {
        throw new Error('Build failed')
      },
      (message) => posted.push(message),
    )
    expect(posted).toEqual([{ done: true, error: { message: 'Build failed', stack: expect.any(String) } }])

    await answerTask(
      () => Promise.reject('plain'),
      (message) => posted.push(message),
    )
    expect(posted.at(-1)).toEqual({ done: true, error: { message: 'plain' } })
  })
})

describe('poolSize', () => {
  it('is --threads, else half the cores (at most 4), and never none', () => {
    expect(poolSize(3)).toBe(3)
    expect(poolSize(0)).toBe(1)
    const cpus = vi.spyOn(os, 'cpus')
    cpus.mockReturnValue(Array.from({ length: 16 }) as os.CpuInfo[])
    expect(poolSize()).toBe(4)
    cpus.mockReturnValue(Array.from({ length: 6 }) as os.CpuInfo[])
    expect(poolSize()).toBe(3)
    cpus.mockReturnValue(Array.from({ length: 1 }) as os.CpuInfo[])
    expect(poolSize()).toBe(1)
    cpus.mockRestore()
  })
})

describe('withoutConfigs', () => {
  it('sends the apps without their loaded configs, and leaves the caller’s alone', () => {
    const app: MarinerProject = {
      mariner: 'app1',
      root: '/app1',
      navigator: 'navigator.ts',
      isJs: false,
      isValid: true,
      packageJson: null,
      configFile: { path: '/app1/mariner.config.ts', config: {}, dependencies: [] } as never,
    }
    const options = {
      setup: { projects: [app], global: { fleet: null } },
      projects: [app],
      fleetGroups: [{ name: 'vue', mode: 'shared' as const, projects: [app] }],
      env: { command: 'build' as const, mode: 'production' },
    }

    const sent = withoutConfigs(options)

    expect(sent.setup.projects[0].configFile).toBeNull()
    expect(sent.projects[0].configFile).toBeNull()
    expect(sent.fleetGroups?.[0].projects[0].configFile).toBeNull()
    expect(app.configFile).not.toBeNull()
  })
})
