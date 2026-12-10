import { describe, expect, it } from 'vitest'
import { cpuTimeMs, foreignLine, foreignLoad, namedProcessTable, processTreeCpu, treeOf } from './cpu'

describe('the CPU of a process tree', () => {
  it("reads ps's time on macOS and Linux", () => {
    expect(cpuTimeMs('0:00.05')).toBe(50)
    expect(cpuTimeMs('1500:14.62')).toBe(90_014_620)
    expect(cpuTimeMs('01:02:03')).toBe(3_723_000)
    expect(cpuTimeMs('1-02:03:04')).toBe(93_784_000)
    expect(cpuTimeMs('?')).toBe(0)
  })

  it('takes a process and all its descendants', () => {
    const row = (pid: number, ppid: number) => ({ pid, ppid, cpuMs: pid, rssKb: 1 })
    const rows = [row(1, 0), row(10, 1), row(11, 10), row(12, 10), row(20, 1), row(13, 11)]
    expect(treeOf(rows, [10]).map((one) => one.pid)).toEqual([10, 11, 12, 13])
    expect(treeOf(rows, [20, 12, 99]).map((one) => one.pid)).toEqual([20, 12])
  })

  it('reads this process', async () => {
    const { cpuMs, rssKb } = await processTreeCpu([process.pid])
    expect(cpuMs).toBeGreaterThan(0)
    expect(rssKb).toBeGreaterThan(1000)
  })
})

describe('the other processes', () => {
  const row = (pid: number, ppid: number, cpuMs: number, name = `p${pid}`) => ({ pid, ppid, cpuMs, rssKb: 1, name })

  it('sums what every process outside the bench used, as % of one core, the busiest first', () => {
    const before = [
      row(0, 0, 0, 'kernel_task'),
      row(1, 0, 0),
      row(5, 1, 100),
      row(6, 5, 0),
      row(7, 1, 0, 'dotnet'),
      row(8, 1, 50, 'Teams'),
    ]
    const after = [
      row(0, 0, 900, 'kernel_task'),
      row(1, 0, 0),
      // the bench (5) and its child (6), and a child started in the window (9): its own
      row(5, 1, 900),
      row(6, 5, 400),
      row(9, 5, 300),
      // others: 7 used 1.5 s, 8 0.25 s, 10 started in the window and used 0.5 s; 4 exited
      row(7, 1, 1500, 'dotnet'),
      row(8, 1, 300, 'Teams'),
      row(10, 1, 500, 'VBCSCompiler'),
    ]
    const load = foreignLoad([...before, row(4, 1, 99)], after, [5], 1000)
    expect(load.cpu).toBe(225)
    expect(load.top.map((one) => [one.name, one.cpu])).toEqual([
      ['dotnet', 150],
      ['VBCSCompiler', 50],
      ['Teams', 25],
    ])
    expect(foreignLine(load)).toBe('dotnet 150% · VBCSCompiler 50% · Teams 25%')
    expect(foreignLine({ cpu: 0, top: [] })).toBe('none')
  })

  it('counts a pid used again by another program whole', () => {
    const load = foreignLoad([row(7, 1, 5000, 'old')], [row(7, 1, 200, 'new')], [], 1000)
    expect(load.top).toEqual([{ pid: 7, name: 'new', cpu: 20 }])
  })

  it('names the processes of this machine by their executable', async () => {
    const rows = await namedProcessTable()
    expect(rows.find((one) => one.pid === process.pid)?.name).toMatch(/node/)
  })
})
