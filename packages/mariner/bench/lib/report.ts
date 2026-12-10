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

const cell = (value: number | undefined, digits = 3) => (value === undefined ? '·' : value.toFixed(digits))

/** A knee as the tables show it: `≥ 2000` a lower bound, `≤ 600` an upper one, `!` when its scenario was contaminated */
const kneeCell = (result: BenchFile, scenario: string) => {
  const metric = result.metrics[`${scenario}.knee`]
  if (!metric) return '·'
  const found = result.knees?.[scenario]
  const bound = found?.bound ? '≥' : found?.below ? '≤' : ''
  const mark = contaminatedCell(result.contaminated, scenario) ? ' !' : ''
  return `${bound}${Math.round(metric.value)}${mark}`
}

/**
 * The run's lead tables, one per page: each mode's CPU per view at the page's fixed rate (Mariner's and the site's,
 * one process), Mariner's instructions per view (macOS), its p50 there (a streamed page's first byte), and its knee at 1 and 4 workers; then Laravel's setups the
 * same way (PHP + nginx + Mariner). Only the rows the run measured; `!` marks a contaminated scenario
 */
export const printLeadTables = (result: BenchFile, log: (line: string) => void, rates: Record<string, number>) => {
  const { metrics } = result
  const value = (id: string) => metrics[id]?.value
  const contaminated = (id: string) => (contaminatedCell(result.contaminated, id) ? '!' : '')
  for (const page of ['light', 'heavy']) {
    const modes = [
      'client-cold',
      'client-warm',
      'rendered-cold',
      'rendered-warm',
      'render',
      'proxy-buffered',
      'proxy-in-order',
      'proxy-any-order',
    ].filter((mode) =>
      [1, 4].some((workers) =>
        Object.keys(metrics).some((id) => id.startsWith(`mariner.${mode}.${page}.w${workers}.`)),
      ),
    )
    if (!modes.length) continue
    log('')
    log(
      paint('bold', `The ${page} page, Mariner alone`) +
        paint(
          'dim',
          `  (CPU ms per view at ${rates[page]} views/s, one process; Mariner's millions of instructions per view; knee views/s within p99 ≤ 100 ms)`,
        ),
    )
    log(
      `  ${pad('mode', 17)}${pad('Mariner', 9, true)}${pad('M instr', 9, true)}${pad('site', 8, true)}${pad('total', 9, true)}${pad('p50 ms', 9, true)}${pad('knee w1', 11, true)}${pad('knee w4', 11, true)}`,
    )
    for (const mode of modes) {
      const w1 = `mariner.${mode}.${page}.w1`
      const p50 = value(`${w1}.fixed.ttfb.p50`) ?? value(`${w1}.fixed.p50`)
      log(
        `  ${pad(mode, 17)}${pad(cell(value(`${w1}.cpu.mariner`)) + contaminated(w1), 9, true)}` +
          `${pad(cell(value(`${w1}.instructions.mariner`), 2), 9, true)}${pad(cell(value(`${w1}.cpu.site`)), 8, true)}${pad(cell(value(`${w1}.cpu.total`)), 9, true)}` +
          `${pad(cell(p50, 1) + (value(`${w1}.fixed.ttfb.p50`) !== undefined ? '*' : ''), 9, true)}` +
          `${pad(kneeCell(result, w1), 11, true)}${pad(kneeCell(result, `mariner.${mode}.${page}.w4`), 11, true)}`,
      )
    }
    if (modes.some((mode) => value(`mariner.${mode}.${page}.w1.fixed.ttfb.p50`) !== undefined))
      log(paint('dim', '  * a streamed page: its first byte'))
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
    ].filter(([, w1, w4]) =>
      Object.keys(metrics).some((id) => id.startsWith(`${w1}.`) || (w4 && id.startsWith(`${w4}.`))),
    )
    if (!setups.length) continue
    log('')
    log(
      paint('bold', `The ${page} page on Laravel`) +
        paint(
          'dim',
          `  (CPU ms per view at ${rates[`laravel.${page}`]} views/s, 1 Mariner worker; Mariner's millions of instructions per view; knee views/s)`,
        ),
    )
    log(
      `  ${pad('setup', 28)}${pad('PHP', 8, true)}${pad('nginx', 8, true)}${pad('Mariner', 9, true)}${pad('M instr', 9, true)}${pad('total', 9, true)}${pad('p50 ms', 9, true)}${pad('knee w1', 11, true)}${pad('knee w4', 11, true)}`,
    )
    for (const [name, w1, w4] of setups) {
      const p50 = value(`${w1}.fixed.ttfb.p50`) ?? value(`${w1}.fixed.p50`)
      log(
        `  ${pad(name!, 28)}${pad(cell(value(`${w1}.cpu.php`)) + contaminated(w1!), 8, true)}` +
          `${pad(cell(value(`${w1}.cpu.nginx`)), 8, true)}${pad(cell(value(`${w1}.cpu.mariner`)), 9, true)}` +
          `${pad(cell(value(`${w1}.instructions.mariner`), 2), 9, true)}` +
          `${pad(cell(value(`${w1}.cpu.total`)), 9, true)}${pad(cell(p50, 1) + (value(`${w1}.fixed.ttfb.p50`) !== undefined ? '*' : ''), 9, true)}` +
          `${pad(kneeCell(result, w1!), 11, true)}${pad(w4 ? kneeCell(result, w4) : '·', 11, true)}`,
      )
    }
  }
}
