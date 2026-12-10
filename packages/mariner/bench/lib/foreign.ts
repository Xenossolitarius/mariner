import { setTimeout as sleep } from 'node:timers/promises'
import { foreignLine, foreignLoad, namedProcessTable, type ForeignLoad } from './cpu'

// The other work on the machine. A knee or a CPU reading taken beside a build, a test run or a video is the machine's,
// not Mariner's. A developer's machine is never idle (an emulator, browsers, chat, the editor: 0.4 to 1.2 cores here),
// so the bench samples that background when it starts (BACKGROUND_SAMPLE) and holds each scenario to the background
// plus a margin: before a scenario it waits while the processes outside its own tree use more than that, and a
// scenario that ran beside more is marked contaminated (reported as such, never a regression, its knee not kept, and
// kept out of a baseline unless --force). `ps` reads them (lib/cpu.ts foreignLoad: the kernel left out)

/** The default margin over the background (`--foreign-margin <cores>`): % of one core */
export const FOREIGN_MARGIN = 100

/** How long the background is sampled when the run starts, ms */
export const BACKGROUND_SAMPLE = 3000

/** How long a scenario waits for the machine to quiet down before it runs anyway (and is likely contaminated) */
const FOREIGN_WAIT = 60_000

/** The sample before each scenario: long enough for `ps`'s 10 ms steps to read one core within 5% */
const SAMPLE = 200

/** The bench's own processes: the runner and everything it started (servers, k6, the site, PHP, browsers) */
const OWN = [process.pid]

/** Where a scenario started: the table and the time, to read its foreign load from when it ends */
export type ForeignSpan = { table: Awaited<ReturnType<typeof namedProcessTable>>; at: number }

const startSpan = async (): Promise<ForeignSpan> => ({ table: await namedProcessTable(), at: performance.now() })

const loadSince = async (span: ForeignSpan) => {
  // A scenario of a few ms (the sizes) is read over SAMPLE at least: `ps` counts in 10 ms steps
  const short = SAMPLE - (performance.now() - span.at)
  if (short > 0) await sleep(short)
  const table = await namedProcessTable()
  return foreignLoad(span.table, table, OWN, Math.max(1, performance.now() - span.at))
}

/** The foreign load over the next `ms` */
export const sampleForeign = async (ms: number) => {
  const span = await startSpan()
  await sleep(ms)
  return loadSince(span)
}

export type ForeignGuard = {
  /** Before a scenario: waits while the other processes are over the bound (one line when it does); its span */
  before: (id: string) => Promise<ForeignSpan>
  /** After a scenario: what the other processes used while it ran */
  after: (span: ForeignSpan) => Promise<ForeignLoad>
}

/**
 * `max`: the background plus the margin, % of one core. Once a wait ran out, the scenarios after it run at once
 * (contaminated) until a sample finds the machine under the bound again: a machine busy for the whole run costs a
 * minute, not a minute per scenario
 */
export const createForeignGuard = (max: number, log: (line: string) => void): ForeignGuard => {
  let waitedInVain = false
  return {
    before: async (id) => {
      let load = await sampleForeign(SAMPLE)
      if (load.cpu <= max) waitedInVain = false
      if (load.cpu > max && !waitedInVain) {
        const started = performance.now()
        log(
          `    waiting for the machine (up to ${FOREIGN_WAIT / 1000} s) before ${id}: other processes at ` +
            `${Math.round(load.cpu)}% of a core, over ${max}% (${foreignLine(load)})`,
        )
        while (load.cpu > max && performance.now() - started < FOREIGN_WAIT) load = await sampleForeign(1000)
        waitedInVain = load.cpu > max
        log(
          `    ${load.cpu > max ? 'still' : 'down to'} ${Math.round(load.cpu)}% after ` +
            `${((performance.now() - started) / 1000).toFixed(0)} s` +
            (waitedInVain
              ? `: ran anyway, and the next scenarios will not wait until it is under (${foreignLine(load)})`
              : ''),
        )
      }
      return startSpan()
    },
    after: loadSince,
  }
}
