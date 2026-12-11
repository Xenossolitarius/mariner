import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

// One bench measurement at a time on the machine: two would share its cores and both measure nothing. A run holds the
// directory `$TMPDIR/mariner-bench.lock` (mkdir is atomic) with its pid in it; another waits, and takes it over from a
// holder that is gone. Any load run by hand holds it too (`acquireBenchLock` from a script, or the same mkdir)

export const LOCK_DIR = path.join(os.tmpdir(), 'mariner-bench.lock')
const PID_FILE = path.join(LOCK_DIR, 'pid')
/** A lock dir with no pid file this long after it was made is a holder that died between the two */
const NO_PID_GRACE = 10_000

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

const holder = (): number | undefined => {
  try {
    const pid = Number(fs.readFileSync(PID_FILE, 'utf8').trim())
    return Number.isInteger(pid) && pid > 0 ? pid : undefined
  } catch {
    return undefined
  }
}

/** The holder is gone: its pid is dead, or it never wrote one */
const stale = () => {
  const pid = holder()
  if (pid !== undefined) return !alive(pid)
  try {
    return Date.now() - fs.statSync(LOCK_DIR).mtimeMs > NO_PID_GRACE
  } catch {
    return false
  }
}

/** Moves a stale lock aside (a rename: of two takers, one moves it), then removes it */
const takeOver = () => {
  const aside = `${LOCK_DIR}.stale-${process.pid}-${Date.now()}`
  try {
    fs.renameSync(LOCK_DIR, aside)
  } catch {
    return
  }
  fs.rmSync(aside, { recursive: true, force: true })
}

let held = false

const release = () => {
  if (!held) return
  held = false
  if (holder() === process.pid) fs.rmSync(LOCK_DIR, { recursive: true, force: true })
}

/** Whether another live process holds the lock (a test that would wait for a whole bench run skips instead) */
export const benchLockHeld = () => fs.existsSync(LOCK_DIR) && holder() !== process.pid && !stale()

/**
 * Takes the bench's lock, waiting while another live process holds it (one line said once); removed when this process
 * exits (SIGINT and SIGTERM handlers that call `process.exit` included)
 */
export const acquireBenchLock = async (log: (line: string) => void = console.log) => {
  if (held) return release
  let told = false
  for (;;) {
    try {
      fs.mkdirSync(LOCK_DIR)
      fs.writeFileSync(PID_FILE, `${process.pid}\n`)
      held = true
      process.once('exit', release)
      return release
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    if (stale()) {
      log(`  taking over the bench lock from pid ${holder() ?? '?'} (gone): ${LOCK_DIR}`)
      takeOver()
      continue
    }
    if (!told) {
      log(`  waiting for the bench lock: pid ${holder() ?? '?'} holds ${LOCK_DIR}`)
      told = true
    }
    await sleep(1000)
  }
}
