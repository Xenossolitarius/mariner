/** The value at `p` (0–1) of sorted values, interpolated between the two nearest */
export const percentile = (sorted: ArrayLike<number>, p: number) => {
  if (sorted.length === 0) return NaN
  const at = (sorted.length - 1) * p
  const low = Math.floor(at)
  const high = Math.ceil(at)
  return sorted[low] + (sorted[high] - sorted[low]) * (at - low)
}

export const sortedCopy = (values: ArrayLike<number>) => Float64Array.from(values).sort()

export const median = (values: readonly number[]) => percentile(sortedCopy(values), 0.5)

export const mean = (values: ArrayLike<number>) => {
  let sum = 0
  for (let i = 0; i < values.length; i++) sum += values[i]
  return values.length ? sum / values.length : NaN
}

/** A growing list of numbers without boxing them */
export class Samples {
  private values = new Float64Array(1024)
  length = 0

  push(value: number) {
    if (this.length === this.values.length) {
      const grown = new Float64Array(this.values.length * 2)
      grown.set(this.values)
      this.values = grown
    }
    this.values[this.length++] = value
  }

  sorted() {
    return this.values.slice(0, this.length).sort()
  }
}

/** Rounds a value for the record: 3 significant digits past the point, whole numbers past 1000 */
export const round = (value: number) => {
  if (!Number.isFinite(value)) return value
  if (Math.abs(value) >= 1000) return Math.round(value)
  return Number(value.toPrecision(4))
}
