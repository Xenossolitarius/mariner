// `pnpm bench:results`: a bench file as markdown (lib/results-md.ts): the lead tables a run prints, a row per load
// scenario, every other metric by family.
//
//   pnpm bench:results                    the baseline (baseline.json) into bench/RESULTS.md, which is committed with it
//   pnpm bench:results <file>             another bench file (results/latest.json, a copy of a baseline) into the same
//                                         path with .md
//     --out <file>                        elsewhere; `-` prints it
//
// `bench:update` writes RESULTS.md with the baseline, and every run writes results/latest.md: this is for a file at
// hand, or after a change to how the page is written (results-md.test.ts checks RESULTS.md against the baseline).
import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import type { BenchFile } from './lib/compare'
import { BASELINE_FILE, README_FILE, RESULTS_MARKDOWN } from './lib/config'
import { resultsMarkdown, writeResultsMarkdown } from './lib/results-md'
import { SCENARIOS } from './scenarios'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { out: { type: 'string' } },
})
if (positionals.length > 1) throw new Error('pnpm bench:results [<file>] [--out <file>|-]: one file at a time')
// Paths are the caller's: from the repo's root `pnpm bench:results` runs in the package (`--filter`), and pnpm says
// where it was called (`INIT_CWD`)
const here = process.env.INIT_CWD ?? process.cwd()
const from = positionals[0] === undefined ? BASELINE_FILE : path.resolve(here, positionals[0])
const baseline = from === BASELINE_FILE
const file = JSON.parse(fs.readFileSync(from, 'utf8')) as BenchFile
if (file.version !== 1 || !file.metrics) throw new Error(`${from}: not a bench file (version 1, with metrics)`)
const scenarios = SCENARIOS.map((scenario) => scenario.id)
if (values.out === '-') {
  process.stdout.write(
    resultsMarkdown(file, {
      scenarios,
      source: path.basename(from),
      baseline,
      readme: path.relative(path.dirname(from), README_FILE),
    }),
  )
} else {
  const to = values.out
    ? path.resolve(here, values.out)
    : baseline
      ? RESULTS_MARKDOWN
      : `${from.replace(/\.json$/, '')}.md`
  writeResultsMarkdown(file, { from, to, readme: README_FILE, baseline, scenarios })
  console.log(`Written: ${path.relative(here, to)} (${Object.keys(file.metrics).length} metrics)`)
}
