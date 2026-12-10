import { styleText } from 'node:util'
import type { BenchFile, Comparison, Row, Status } from './compare'
import { contaminatedCell, TOLERANCES } from './compare'

const color = process.stdout.isTTY && !process.env.NO_COLOR
const paint = (format: Parameters<typeof styleText>[0], text: string) => (color ? styleText(format, text) : text)

/** A value in its unit, as the table shows it */
export const formatValue = (value: number | undefined, unit: string) => {
  if (value === undefined) return '—'
  if (!Number.isFinite(value)) return String(value)
  switch (unit) {
    case 'B':
      return `${Math.round(value).toLocaleString('en-US')} B`
    case 'req/s':
    case 'views/s':
      return `${Math.round(value).toLocaleString('en-US')} ${unit}`
    case 'MB':
      return `${value.toFixed(0)} MB`
    case '×':
      return `${value.toFixed(2)}×`
    case 'MB/s':
      return `${value.toFixed(1)} MB/s`
    case 'M':
      return `${value < 10 ? value.toFixed(2) : value.toFixed(1)} M instr`
    case 'conn/view':
      return `${value.toFixed(3)} conn/view`
    case 'ms':
      return `${value < 1 ? value.toFixed(3) : value < 10 ? value.toFixed(2) : value < 100 ? value.toFixed(1) : value.toFixed(0)} ms`
    default:
      return `${value} ${unit}`
  }
}

const STATUS: Record<Status, string> = {
  ok: 'ok',
  faster: 'faster',
  slower: 'slower (not gated)',
  regressed: 'REGRESSED',
  new: 'new',
  'not compared': 'not compared',
  contaminated: 'contaminated (other work)',
}

const statusText = (row: Row) => {
  const text = STATUS[row.status]
  if (row.status === 'regressed') return paint(['red', 'bold'], text)
  if (row.status === 'faster') return paint('green', text)
  if (row.status === 'slower') return paint('yellow', text)
  if (row.status === 'ok') return paint('dim', text)
  return text
}

const deltaText = (row: Row) => {
  if (row.delta === undefined) return ''
  if (!Number.isFinite(row.delta)) return 'n/a'
  const percent = row.delta * 100
  return `${percent >= 0 ? '+' : ''}${percent.toFixed(1)}%`
}

const pad = (text: string, width: number, right = false) => {
  // eslint-free width: the escape codes of styled text take no columns
  // oxlint-disable-next-line no-control-regex
  const visible = text.replace(/\u001b\[[0-9;]*m/g, '').length
  const fill = ' '.repeat(Math.max(0, width - visible))
  return right ? fill + text : text + fill
}

/** Past this many rows, the comparison shows only those that moved (or are new to the baseline: one line for them) */
const ALL_ROWS = 160

/**
 * One table per scenario (`groupOf`: the scenario a metric belongs to): each metric, its value, the baseline's, the
 * change and its status. A big run shows only the rows that moved past their tolerance
 */
export const printComparison = (
  comparison: Comparison,
  log: (line: string) => void = console.log,
  groupOf: (id: string) => string | undefined = (id) => id.split('.')[0],
) => {
  const quiet = new Set<Status>(['ok', 'new', 'not compared'])
  const big = comparison.rows.length > ALL_ROWS
  const shown = big ? comparison.rows.filter((row) => !quiet.has(row.status)) : comparison.rows
  const suites = new Map<string, Row[]>()
  for (const row of shown) {
    const suite = row.id.startsWith('ratios.') ? 'ratios' : (groupOf(row.id) ?? row.id.split('.')[0]!)
    suites.set(suite, [...(suites.get(suite) ?? []), row])
  }
  if (big) {
    const count = (status: Status) => comparison.rows.filter((row) => row.status === status).length
    log('')
    log(
      `${comparison.rows.length} metrics: ${count('ok')} ok, ${count('new')} new, ${count('not compared')} not ` +
        `compared${shown.length ? '; the others below' : ''}`,
    )
  }
  for (const [suite, rows] of suites) {
    const kinds = [...new Set(rows.map((row) => row.metric.kind))]
    const tolerance = (kind: (typeof kinds)[number]) => `±${Math.round(TOLERANCES[kind] * 100)}%`
    log('')
    log(
      paint('bold', `${suite}`) +
        paint(
          'dim',
          `  (tolerance ${kinds.length === 1 ? tolerance(kinds[0]!) : kinds.map((kind) => `${kind} ${tolerance(kind)}`).join(', ')})`,
        ),
    )
    const name = Math.max(...rows.map((row) => row.id.length - suite.length - 1), 6)
    for (const row of rows) {
      const id = row.id === suite ? row.id : row.id.slice(suite.length + 1)
      log(
        `  ${pad(row.metric.gate ? id : paint('dim', id), name)}  ${pad(formatValue(row.metric.value, row.metric.unit), 16, true)}` +
          `  ${pad(formatValue(row.base, row.metric.unit), 16, true)}  ${pad(deltaText(row), 8, true)}  ${statusText(row)}`,
      )
    }
  }
}

/** A table's column: its name, and whether its cells are numbers (aligned right) */
export type Column = { name: string; right?: boolean }

/**
 * A table the run prints and `bench:results` writes (lib/results-md.ts): its title, a note on what its numbers are,
 * its columns and rows, and the notes on its marks
 */
export type Table = { title: string; note: string; columns: Column[]; rows: string[][]; footnotes: string[] }

/** A cell without a value */
export const NONE = '·'

export const cell = (value: number | undefined, digits = 3) => (value === undefined ? NONE : value.toFixed(digits))

/** The marks a cell may carry, and what each means under its table */
const MARKS: Array<[mark: string, note: string]> = [
  ['†', '† a streamed page: its first byte'],
  ['≥', '≥ a lower bound: no window broke the SLO before the ramp (or its connection cap) ended'],
  ['≤', "≤ below the ramp's start: its first window broke the SLO already"],
  ['!', '! ran beside other work (contaminated): not compared'],
]

/** The notes for the marks a table's cells carry */
export const footnotesOf = (rows: string[][]) =>
  MARKS.filter(([mark]) => rows.some((row) => row.some((text) => text.includes(mark)))).map(([, note]) => note)

/** The table without the columns no row has a value in, but those named in `keep` */
export const withoutEmpty = (table: Table, keep: readonly string[]): Table => {
  const kept = table.columns.map(
    (column, index) => keep.includes(column.name) || table.rows.some((row) => row[index] !== NONE),
  )
  return {
    ...table,
    columns: table.columns.filter((_, index) => kept[index]),
    rows: table.rows.map((row) => row.filter((_, index) => kept[index])),
  }
}

/** A knee as the tables show it: `≥ 2000` a lower bound, `≤ 600` an upper one, `!` when its scenario was contaminated */
export const kneeCell = (result: BenchFile, scenario: string) => {
  const metric = result.metrics[`${scenario}.knee`]
  if (!metric) return NONE
  const found = result.knees?.[scenario]
  const bound = found?.bound ? '≥' : found?.below ? '≤' : ''
  const mark = contaminatedCell(result.contaminated, scenario) ? ' !' : ''
  return `${bound}${Math.round(metric.value)}${mark}`
}

/** The rates the scenarios' CPU windows ran at (each reading records its own), else `fallback`: `400 views/s` */
const ratesOf = (result: BenchFile, scenarios: string[], fallback: number | undefined) => {
  const found = new Set<number>()
  for (const id of scenarios) {
    const rate = result.metrics[`${id}.cpu.total`]?.rate
    if (rate !== undefined) found.add(rate)
  }
  const rates = found.size ? [...found] : fallback === undefined ? [] : [fallback]
  return rates.length
    ? `at ${rates.map((rate) => rate.toLocaleString('en-US')).join(' and ')} views/s`
    : 'at its fixed rate'
}

const MODES = [
  'client-cold',
  'client-warm',
  'rendered-cold',
  'rendered-warm',
  'render',
  'proxy-buffered',
  'proxy-in-order',
  'proxy-any-order',
]
const WORKER_COUNTS = [1, 2, 4, 8]

const KNEE = 'knee: views/s until more than 1% of the views take over 100 ms, by Mariner worker count'

/** A p50 at the fixed rate: a streamed page's first byte (marked), else the whole view's */
const p50Cell = (result: BenchFile, scenario: string) => {
  const ttfb = result.metrics[`${scenario}.fixed.ttfb.p50`]?.value
  return ttfb === undefined ? cell(result.metrics[`${scenario}.fixed.p50`]?.value) : `${cell(ttfb)}†`
}

/**
 * The lead tables, one per page: each mode's CPU per view at the page's fixed rate (Mariner's and the site's, one
 * process), Mariner's instructions per view (macOS), its p50 there (a streamed page's first byte), and its knee by
 * worker count; then Laravel's setups the same way (PHP + nginx + Mariner). Only the rows measured, only the optional
 * columns with a value; `!` marks a contaminated scenario. `rates`: each page's fixed rate where the readings do not
 * record theirs (`light`, `heavy`, `laravel.light`, `laravel.heavy`)
 */
export const leadTables = (result: BenchFile, rates: Record<string, number> = {}): Table[] => {
  const { metrics } = result
  const ids = Object.keys(metrics)
  const value = (id: string) => metrics[id]?.value
  const contaminated = (id: string) => (contaminatedCell(result.contaminated, id) ? '!' : '')
  const has = (scenario: string) => ids.some((id) => id.startsWith(`${scenario}.`))
  const tables: Table[] = []
  for (const page of ['light', 'heavy']) {
    const modes = MODES.filter((mode) => WORKER_COUNTS.some((workers) => has(`mariner.${mode}.${page}.w${workers}`)))
    if (!modes.length) continue
    const rows = modes.map((mode) => {
      const w1 = `mariner.${mode}.${page}.w1`
      return [
        mode,
        cell(value(`${w1}.cpu.mariner`)) + contaminated(w1),
        cell(value(`${w1}.instructions.mariner`), 2),
        cell(value(`${w1}.cpu.site`)),
        cell(value(`${w1}.cpu.total`)),
        p50Cell(result, w1),
        ...WORKER_COUNTS.map((workers) => kneeCell(result, `mariner.${mode}.${page}.w${workers}`)),
      ]
    })
    tables.push(
      withoutEmpty(
        {
          title: `The ${page} page, Mariner alone`,
          note:
            `CPU ms per view ${ratesOf(
              result,
              modes.map((mode) => `mariner.${mode}.${page}.w1`),
              rates[page],
            )}, one ` +
            `process (Mariner, the site, both); M instr: Mariner's millions of instructions per view; p50 ms at that ` +
            `rate; ${KNEE}`,
          columns: [
            { name: 'mode' },
            ...['Mariner', 'M instr', 'site', 'total', 'p50 ms'].map((name) => ({ name, right: true })),
            ...WORKER_COUNTS.map((workers) => ({ name: `knee w${workers}`, right: true })),
          ],
          rows,
          footnotes: footnotesOf(rows),
        },
        ['Mariner', 'total', 'p50 ms', 'knee w1', 'knee w4'],
      ),
    )
  }
  for (const page of ['light', 'heavy']) {
    const setups = [
      ['alone', `laravel.alone.${page}`, undefined],
      ...['buffered', 'calls-app', 'any-order', 'in-order'].map((mode) => [
        `Laravel in front, ${mode}`,
        `laravel.front-${mode}.${page}.w1`,
        `laravel.front-${mode}.${page}.w4`,
      ]),
      ...['buffered', 'in-order', 'any-order'].map((mode) => [
        `Mariner in front, ${mode}`,
        `laravel.mariner-${mode}.${page}.w1`,
        `laravel.mariner-${mode}.${page}.w4`,
      ]),
    ].filter(([, w1, w4]) => has(w1!) || (w4 !== undefined && has(w4)))
    if (!setups.length) continue
    const rows = setups.map(([name, w1, w4]) => [
      name!,
      cell(value(`${w1}.cpu.php`)) + contaminated(w1!),
      cell(value(`${w1}.cpu.nginx`)),
      cell(value(`${w1}.cpu.mariner`)),
      cell(value(`${w1}.instructions.mariner`), 2),
      cell(value(`${w1}.cpu.total`)),
      p50Cell(result, w1!),
      kneeCell(result, w1!),
      w4 ? kneeCell(result, w4) : NONE,
    ])
    tables.push(
      withoutEmpty(
        {
          title: `The ${page} page on Laravel`,
          note:
            `CPU ms per view ${ratesOf(
              result,
              setups.map(([, w1]) => w1!),
              rates[`laravel.${page}`],
            )}, one Mariner ` +
            `worker (PHP-FPM, nginx, Mariner, all three); M instr: Mariner's millions of instructions per view; ` +
            `p50 ms at that rate; ${KNEE}`,
          columns: [
            { name: 'setup' },
            ...['PHP', 'nginx', 'Mariner', 'M instr', 'total', 'p50 ms', 'knee w1', 'knee w4'].map((name) => ({
              name,
              right: true,
            })),
          ],
          rows,
          footnotes: footnotesOf(rows),
        },
        ['PHP', 'nginx', 'Mariner', 'total', 'p50 ms', 'knee w1', 'knee w4'],
      ),
    )
  }
  return tables
}

/** A table on the console: its title and note, its columns padded, its notes */
const printTable = (table: Table, log: (line: string) => void) => {
  const widths = table.columns.map((column, index) =>
    Math.max(column.name.length, ...table.rows.map((row) => row[index]!.length)),
  )
  const line = (cells: string[]) =>
    `  ${cells.map((text, index) => (table.columns[index]!.right ? pad(text, widths[index]! + 2, true) : pad(text, widths[index]!))).join('')}`
  log('')
  log(paint('bold', table.title) + paint('dim', `  (${table.note})`))
  log(line(table.columns.map((column) => column.name)))
  for (const row of table.rows) log(line(row))
  for (const note of table.footnotes) log(paint('dim', `  ${note}`))
}

/** The run's lead tables (leadTables) on the console */
export const printLeadTables = (result: BenchFile, log: (line: string) => void, rates: Record<string, number>) => {
  for (const table of leadTables(result, rates)) printTable(table, log)
}
