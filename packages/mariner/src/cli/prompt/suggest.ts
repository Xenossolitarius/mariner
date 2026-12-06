/** Edits (insert, delete, replace, swap two neighbours) that turn `a` into `b`: optimal string alignment distance */
export const editDistance = (a: string, b: string): number => {
  const rows = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)])
  for (let j = 1; j <= b.length; j++) rows[0][j] = j

  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      rows[i][j] = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        rows[i][j] = Math.min(rows[i][j], rows[i - 2][j - 2] + 1)
      }
    }
  }
  return rows[a.length][b.length]
}

/**
 * The names a mistyped one probably meant, closest first: up to 3 edits away and at least 40% alike
 * (as commander suggests commands and options), or starting with what was typed
 */
export const suggest = (input: string, candidates: readonly string[]): string[] => {
  const word = input.toLowerCase()
  return candidates
    .map((candidate) => {
      const name = candidate.toLowerCase()
      const distance = editDistance(word, name)
      const length = Math.max(word.length, name.length)
      const close = distance <= 3 && (length - distance) / length > 0.4
      const prefix = word.length >= 2 && name.startsWith(word)
      return { candidate, distance, match: close || prefix }
    })
    .filter(({ match, candidate }) => match && candidate !== input)
    .sort((a, b) => a.distance - b.distance || a.candidate.localeCompare(b.candidate))
    .map(({ candidate }) => candidate)
}

/** `, did you mean app1?` or nothing */
export const didYouMean = (input: string, candidates: readonly string[]) => {
  const [best] = suggest(input, candidates)
  return best ? `, did you mean ${best}?` : ''
}
