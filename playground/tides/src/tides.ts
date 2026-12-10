// Tides as a tide service would give them, and what the table and the chart compute from them. Plain functions of the
// data: the server's render and the browser's hydration compute the same strings from the same cargo

export type PortId = 'brest' | 'saint-malo' | 'plymouth'
export type Unit = 'm' | 'ft'

/** A high or a low water: when (ms, UTC; `time` as HH:MM UTC) and how high (metres above chart datum) */
export type Tide = { kind: 'high' | 'low'; at: number; time: string; height: number }

/** A port's tides of the day, from the one before the day starts to the one after it ends (the chart's curve) */
export type Port = { id: PortId; name: string; tides: Tide[] }

export type TidesCargo = {
  /** The day, as the table shows it (`Tue 8 Dec`, UTC) */
  day: string
  /** Its start, ms UTC */
  dayStart: number
  /** When the cargo ran, ms UTC: the time the page view's data is from */
  issued: number
  /** The how-manyth run of the cargo in the process that ran it: one per page view */
  run: number
  ports: Port[]
}

const MINUTE = 60_000
export const DAY = 24 * 60 * MINUTE
/** A semidiurnal tide: a high water every 12 h 25 min, a low water halfway between */
const PERIOD = 745.2 * MINUTE
/** Springs to springs: the range swells and shrinks over half a lunar month */
const SPRING_NEAP = 14.77 * DAY
/** A high water at Brest at springs, give or take: where the made-up tide starts */
const EPOCH = Date.UTC(2026, 0, 3, 5, 47)

const PORTS: { id: PortId; name: string; offset: number; mean: number; range: number }[] = [
  { id: 'brest', name: 'Brest', offset: 0, mean: 4.3, range: 5.8 },
  { id: 'saint-malo', name: 'Saint-Malo', offset: 41 * MINUTE, mean: 6.7, range: 9.6 },
  { id: 'plymouth', name: 'Plymouth', offset: -54 * MINUTE, mean: 3.3, range: 4.4 },
]

const hhmm = (at: number) => new Date(at).toISOString().slice(11, 16)
const round = (value: number, digits = 1) => Math.round(value * 10 ** digits) / 10 ** digits
/** Made once: a formatter costs far more to make than to use, and the cargo runs per page view */
const dayFormat = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
})

/** The ports' tides on the day of `at` (UTC): illustrative, not for navigation */
export const tidesOn = (at: number): Pick<TidesCargo, 'day' | 'dayStart' | 'ports'> => {
  const dayStart = Math.floor(at / DAY) * DAY
  const day = dayFormat.format(dayStart)
  const ports = PORTS.map(({ id, name, offset, mean, range }) => {
    const tides: Tide[] = []
    const half = PERIOD / 2
    // The last extreme before the day, every one in it, and the first one after it
    let k = Math.floor((dayStart - EPOCH - offset) / half)
    for (; ; k++) {
      const tideAt = EPOCH + offset + k * half
      const spring = 0.78 + 0.22 * Math.cos((2 * Math.PI * (tideAt - EPOCH)) / SPRING_NEAP)
      const kind = k % 2 === 0 ? 'high' : 'low'
      const height = mean + ((kind === 'high' ? 1 : -1) * range * spring) / 2
      tides.push({ kind, at: tideAt, time: hhmm(tideAt), height: round(height) })
      if (tideAt >= dayStart + DAY) break
    }
    return { id, name, tides }
  })
  return { day, dayStart, ports }
}

/** The water's height at `at`, between the two extremes around it (a half cosine) */
export const heightAt = (tides: Tide[], at: number) => {
  const after = tides.findIndex((tide) => tide.at >= at)
  if (after <= 0) return tides[Math.max(after, 0)].height
  const [a, b] = [tides[after - 1], tides[after]]
  const phase = (at - a.at) / (b.at - a.at)
  return (a.height + b.height) / 2 + ((a.height - b.height) / 2) * Math.cos(Math.PI * phase)
}

/** The day's tides, without the ones before and after it that only draw the curve */
export const ofTheDay = (tides: Tide[], dayStart: number) =>
  tides.filter((tide) => tide.at >= dayStart && tide.at < dayStart + DAY)

/** The first tide after `at` */
export const nextTide = (tides: Tide[], at: number) => tides.find((tide) => tide.at > at)

export const formatHeight = (metres: number, unit: Unit) =>
  unit === 'm' ? `${metres.toFixed(1)} m` : `${(metres * 3.28084).toFixed(1)} ft`

export const formatTime = (at: number) => `${hhmm(at)} UTC`
