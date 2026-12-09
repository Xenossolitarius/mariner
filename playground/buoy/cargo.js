// Runs per page view (`runtime` cargo, mariner.config.js): a renderer runs it once for each page it renders, the page
// embeds the result once, the server renders the card with it and the browser hydrates the card with it. The readings
// are made up from the time (illustrative, no real buoy) and every value is a string formatted here, so neither side
// formats a number or a date in its own locale. `run` counts the runs in the process that runs them (a global, so a
// reloaded cargo module keeps counting)
const counter = /** @type {{ __buoyCargoRuns?: number }} */ (globalThis)

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']

/** @returns {Promise<import('./src/buoy.js').BuoyCargo>} */
export const cargo = async () => {
  const issued = Date.now()
  const hours = issued / 3_600_000
  const run = (counter.__buoyCargoRuns = (counter.__buoyCargoRuns ?? 0) + 1)
  const waves = `${(1.8 + 0.9 * Math.sin(hours / 5)).toFixed(1)} m every ${Math.round(9 + 3 * Math.cos(hours / 7))} s`
  const wind = `${Math.round(16 + 8 * Math.sin(hours / 3))} kn from the ${COMPASS[Math.floor(hours / 6) % 8]}`
  return {
    station: "Ouessant · Créac'h",
    readings: [
      { label: 'Waves', value: waves },
      { label: 'Wind', value: wind },
      { label: 'Water', value: `${(12.5 + 1.5 * Math.sin(hours / 1400)).toFixed(1)} °C` },
    ],
    reported: `${new Date(issued).toISOString().slice(11, 16)} UTC`,
    run,
  }
}
