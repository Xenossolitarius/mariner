/** Releases kept per app by default: the last 5 built (besides the live one and a canary) */
export const DEFAULT_KEEP = 5
/** The default grace period: 7 days */
export const DEFAULT_GRACE = '7d'

const UNITS: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 }

/** `7d`, `12h`, `30m`, `45s`, `2w` or `0` in milliseconds; undefined when it is not one */
export const parseDuration = (text: string) => {
  if (text.trim() === '0') return 0
  const match = /^(\d+(?:\.\d+)?)\s*([smhdw])$/.exec(text.trim())
  return match ? Number(match[1]) * UNITS[match[2]] : undefined
}
