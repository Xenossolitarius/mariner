import type { LogbookCargo } from './src/types'

// Inline cargo (mariner.config.ts): `sail serve` puts it into `navigator.js` per request; a server-rendered page
// embeds it once and the browser reads that copy, so the hydration has the values the server rendered with. `run`
// counts the runs in the process that runs them (a global, so a reloaded cargo module keeps counting)
const counter = globalThis as { __logbookCargoRuns?: number }

const WINDS = ['NW 4', 'W 5', 'SW 3', 'N 2', 'NE 4', 'S 6', 'W 3']
const SEAS = ['Moderate', 'Rough', 'Slight', 'Smooth', 'Moderate', 'Very rough', 'Slight']

export const cargo = async (): Promise<LogbookCargo> => {
  const issued = Date.now()
  const run = (counter.__logbookCargoRuns = (counter.__logbookCargoRuns ?? 0) + 1)
  // The weather of the day (UTC), the same all day
  const day = Math.floor(issued / 86_400_000) % WINDS.length
  return {
    vessel: 'Mariner',
    issued,
    run,
    entries: [
      { id: 'e3', time: '12:00 UTC', text: 'Noon sight taken. Course 247°, 6.2 kn.', position: '48°02′N 5°41′W' },
      { id: 'e2', time: '08:30 UTC', text: 'Ushant abeam to port, 9 nm. Traffic light.', position: '48°27′N 5°16′W' },
      { id: 'e1', time: '06:10 UTC', text: 'Cast off from Brest, all hands aboard.', position: '48°23′N 4°29′W' },
    ],
    conditions: { wind: WINDS[day], sea: SEAS[day], visibility: 'Good', pressure: 1009 + day * 2 },
  }
}
