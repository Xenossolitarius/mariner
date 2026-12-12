import fs from 'node:fs'
import path from 'node:path'
import type { BenchFile, Metric } from './compare'
import { contaminatedCell } from './compare'
import {
  cell,
  footnotesOf,
  formatValue,
  kneeCell,
  leadTables,
  NONE,
  withoutEmpty,
  type Column,
  type Table,
} from './report'

// A bench file as markdown (`pnpm bench:results`): the lead tables (lib/report.ts, as a run prints them), a row per
// load scenario, every other metric by family, the old suites' metrics a baseline still holds, the run's notes.
// RESULTS.md is the committed baseline's (`bench:update` writes it with the baseline, a test checks they agree); every
// run writes results/latest.md. Pure but for writeResultsMarkdown; nothing in it depends on the date it was written

/** Where a file's markdown goes and what it links to, relative to it */
export type MarkdownOptions = {
  /** The scenarios' ids in the full set's order (scenarios/index.ts): what orders the rows and tells old ids apart */
  scenarios: readonly string[]
  /** The bench file's path from the markdown file, and whether it is the committed baseline */
  source: string
  baseline: boolean
  /** The bench's README from the markdown file */
  readme: string
}

/**
 * The width oxfmt gives a cell's text: one column a character. The bench's tables hold ids, numbers, units and the
 * marks (`≥ ≤ † ! · × µ`): one UTF-16 unit each, none wide
 */
const widthOf = (text: string) => text.length

/** A markdown table as oxfmt writes it: each column as wide as its widest cell (at least 3), numbers aligned right */
export const markdownTable = (columns: Column[], rows: string[][]) => {
  const escaped = rows.map((row) => row.map((text) => text.replaceAll('|', '\\|')))
  const widths = columns.map((column, index) =>
    Math.max(3, widthOf(column.name), ...escaped.map((row) => widthOf(row[index]!))),
  )
  const line = (cells: string[]) =>
    `| ${cells
      .map((text, index) => {
        const fill = ' '.repeat(widths[index]! - widthOf(text))
        return columns[index]!.right ? fill + text : text + fill
      })
      .join(' | ')} |`
  const rule = `| ${columns.map((column, index) => (column.right ? `${'-'.repeat(widths[index]! - 1)}:` : '-'.repeat(widths[index]!))).join(' | ')} |`
  return [line(columns.map((column) => column.name)), rule, ...escaped.map(line)].join('\n')
}

/** A lead table (lib/report.ts) as a section: its title, its note, the table, its marks */
const tableSection = (table: Table, level: string) =>
  [
    `${level} ${table.title}`,
    `${table.note[0]!.toUpperCase()}${table.note.slice(1)}.`,
    markdownTable(table.columns, table.rows),
    ...(table.footnotes.length ? [table.footnotes.join('\\\n')] : []),
  ].join('\n\n')

/** The scenario a metric belongs to: the longest id it starts with (or is) */
const scenarioIn = (scenarios: readonly string[]) => (id: string) => {
  let found: string | undefined
  for (const scenario of scenarios)
    if ((id === scenario || id.startsWith(`${scenario}.`)) && scenario.length > (found?.length ?? 0)) found = scenario
  return found
}

/** Each family's heading: a scenario's family is its id's first part */
const FAMILIES: Record<string, string> = {
  sizes: 'Sizes',
  'in-process': 'In process',
  startup: 'Startup',
  mariner: "Mariner's server",
  hol: 'Head-of-line blocking',
  browser: 'The browser',
  nitro: 'The Nitro module',
  dev: '`sail dev`',
  laravel: 'Laravel',
  backend: 'A backend in front of the page endpoint',
  cached: 'Renders kept, in each process and shared',
  ratios: 'Ratios',
}
const familyOf = (id: string) => id.split('.')[0]!
const familyTitle = (family: string) => FAMILIES[family] ?? `\`${family}\``

/** The parties' order in a load scenario's columns (lib/load-scenario.ts's `parties`), the others after them */
const PARTIES = ['mariner', 'nitro', 'site', 'php', 'nginx', 'go', 'python', 'redis']

/** A load scenario's metrics a row shows, by the part of the id after the scenario's */
type LoadColumn = { name: string; suffix: string; digits: number; scale?: number }

/** The columns of a family's load scenarios, given its parties (only those with a value stay) */
const loadColumns = (parties: string[]): LoadColumn[] => [
  ...parties.map((party) => ({ name: `CPU ${party}`, suffix: `cpu.${party}`, digits: 3 })),
  { name: 'CPU total', suffix: 'cpu.total', digits: 3 },
  ...parties.map((party) => ({ name: `M instr ${party}`, suffix: `instructions.${party}`, digits: 2 })),
  { name: 'RSS MB', suffix: 'rss', digits: 0 },
  { name: 'peak MB', suffix: 'peak', digits: 1 },
  { name: 'p50 ms', suffix: 'fixed.p50', digits: 3 },
  { name: 'p95 ms', suffix: 'fixed.p95', digits: 3 },
  { name: 'p99 ms', suffix: 'fixed.p99', digits: 3 },
  { name: 'first byte p50', suffix: 'fixed.ttfb.p50', digits: 3 },
  { name: 'first byte p95', suffix: 'fixed.ttfb.p95', digits: 3 },
  { name: 'first byte p99', suffix: 'fixed.ttfb.p99', digits: 3 },
  { name: 'conn/view', suffix: 'connections', digits: 3 },
  { name: 'view KB', suffix: 'bytes', digits: 1, scale: 1 / 1024 },
]

/** The knee's own columns, after the knee */
const KNEE_COLUMNS: LoadColumn[] = [
  { name: 'knee p50 ms', suffix: 'knee.p50', digits: 3 },
  { name: 'knee p99 ms', suffix: 'knee.p99', digits: 3 },
]

/** A scenario that ran a CPU window or a ramp */
const isLoad = (metrics: Record<string, Metric>, scenario: string) =>
  `${scenario}.cpu.total` in metrics || `${scenario}.knee` in metrics

/** A family's load scenarios, a row each: the rate, its CPU window's readings, its knee. The metrics it showed */
const loadTable = (file: BenchFile, family: string, scenarios: string[]) => {
  const { metrics } = file
  const found = new Set<string>()
  for (const scenario of scenarios)
    for (const id of Object.keys(metrics))
      if (id.startsWith(`${scenario}.cpu.`) && id !== `${scenario}.cpu.total`) found.add(id.slice(scenario.length + 5))
  const parties = [
    ...PARTIES.filter((party) => found.has(party)),
    ...[...found].filter((party) => !PARTIES.includes(party)).sort(),
  ]
  const columns = loadColumns(parties)
  const shown = new Set<string>()
  const rows = scenarios.map((scenario) => {
    const at = (suffix: string) => {
      const id = `${scenario}.${suffix}`
      if (id in metrics) shown.add(id)
      return metrics[id]?.value
    }
    const cells = (list: LoadColumn[]) =>
      list.map(({ suffix, digits, scale }) => {
        const value = at(suffix)
        return cell(value === undefined ? undefined : value * (scale ?? 1), digits)
      })
    const rate = metrics[`${scenario}.cpu.total`]?.rate
    if (`${scenario}.knee` in metrics) shown.add(`${scenario}.knee`)
    return [
      `${scenario.slice(family.length + 1)}${contaminatedCell(file.contaminated, scenario) ? ' !' : ''}`,
      rate === undefined ? NONE : String(rate),
      ...cells(columns),
      kneeCell(file, scenario),
      ...cells(KNEE_COLUMNS),
    ]
  })
  const table = withoutEmpty(
    {
      title: familyTitle(family),
      note: '',
      columns: [
        { name: 'scenario' },
        { name: 'rate', right: true },
        ...[...columns.map(({ name }) => name), 'knee', ...KNEE_COLUMNS.map(({ name }) => name)].map((name) => ({
          name,
          right: true,
        })),
      ],
      rows,
      footnotes: footnotesOf(rows),
    },
    [],
  )
  return { table, shown }
}

/** A metric's value as a table shows it: its unit, a knee's bound, a contaminated scenario's mark */
const valueCell = (file: BenchFile, id: string, scenario: string | undefined) => {
  const metric = file.metrics[id]!
  const bound = scenario !== undefined && id === `${scenario}.knee` ? file.knees?.[scenario] : undefined
  const mark = bound?.bound ? '≥ ' : bound?.below ? '≤ ' : ''
  return `${mark}${formatValue(metric.value, metric.unit)}${contaminatedCell(file.contaminated, id) ? ' !' : ''}`
}

/** Metrics a row each: the id after its family's, the value, whether a change past its tolerance fails a run */
const metricTable = (
  file: BenchFile,
  family: string,
  ids: string[],
  scenarioOf: (id: string) => string | undefined,
) => {
  const rows = ids.map((id) => [
    id.slice(family.length + 1),
    valueCell(file, id, scenarioOf(id)),
    file.metrics[id]!.gate ? 'yes' : '',
  ])
  const footnotes = footnotesOf(rows)
  return [
    markdownTable([{ name: 'metric' }, { name: 'value', right: true }, { name: 'gated' }], rows),
    ...(footnotes.length ? [footnotes.join('\\\n')] : []),
  ].join('\n\n')
}

/** Ids grouped by family, the families in `order` (the others after them, by name) */
const byFamily = (ids: string[], order: readonly string[]) => {
  const groups = new Map<string, string[]>()
  for (const id of ids) groups.set(familyOf(id), [...(groups.get(familyOf(id)) ?? []), id])
  const rank = (family: string) => (order.includes(family) ? order.indexOf(family) : order.length)
  return [...groups].sort(([a], [b]) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0))
}

const MB = (value: number) => `${Math.round(value).toLocaleString('en-US')} MB`

/** The machine and the run, a line each */
const header = (file: BenchFile, options: MarkdownOptions) => {
  const { machine } = file
  const lines = [
    `- **Machine**: ${machine.cpu}, ${machine.cores} cores · ${machine.os}, ${machine.arch} · Node ${machine.node}` +
      ` · PHP ${machine.php ?? 'none'}`,
  ]
  const network = machine.network
  if (network)
    lines.push(
      `- **TCP limits**: a listen queue of ${network.somaxconn ?? '?'} · TIME_WAIT ${network.timeWait ?? '?'} s · ` +
        `${network.ports?.toLocaleString('en-US') ?? '?'} ephemeral ports`,
    )
  if (machine.memory)
    lines.push(
      `- **Memory** at the start: ${MB(machine.memory.total)}, ${MB(machine.memory.available)} available, ` +
        `${MB(machine.memory.swapUsed)} of swap in use`,
    )
  if (machine.background)
    lines.push(
      `- **Other work** at the start: ${Math.round(machine.background.cpu)}% of a core (a scenario past ` +
        `${Math.round(machine.background.cpu + machine.background.margin)}% is contaminated)`,
    )
  lines.push(
    `- **${options.baseline ? 'Last updated' : 'Run'}**: ${file.date.slice(0, 10)} at \`${file.commit}\`` +
      `${file.rounds ? `, ${file.rounds} round${file.rounds > 1 ? 's' : ''}` : ''}${file.quick ? ', quick (short windows and ramps)' : ''}`,
  )
  return lines.join('\n')
}

/** What did not go as planned: skipped, failed and contaminated scenarios, the verify's checks */
const notes = (file: BenchFile) => {
  const parts: string[] = []
  const failed = Object.entries(file.scenarios ?? {}).filter(([, run]) => run.status !== 'ok')
  if (failed.length)
    parts.push(
      failed
        .map(([id, run]) => `- \`${id}\`: ${run.status}${run.why ? ` (${run.why.split('\n')[0]!.slice(0, 160)})` : ''}`)
        .join('\n'),
    )
  if (file.skipped && Object.keys(file.skipped).length)
    parts.push(
      Object.entries(file.skipped)
        .map(([id, why]) => `- \`${id}\`: skipped (${why})`)
        .join('\n'),
    )
  if (file.contaminated && Object.keys(file.contaminated).length)
    parts.push(
      Object.entries(file.contaminated)
        .map(([id, what]) => `- \`${id}\`: ran beside other work (${what})`)
        .join('\n'),
    )
  if (file.checks?.length)
    parts.push(
      "The verify: a window at a share of the baseline's knee, kept when its views kept p99 ≤ 100 ms.",
      markdownTable(
        [
          { name: 'scenario' },
          ...['views/s', 'baseline knee', 'p50 ms', 'p99 ms'].map((name) => ({ name, right: true })),
          { name: 'kept' },
        ],
        file.checks.map((check) => [
          check.id,
          String(Math.round(check.rate)),
          String(Math.round(check.baseline)),
          cell(check.p50),
          cell(check.p99),
          check.pass ? `yes${check.retried ? ' (retried)' : ''}` : `no: ${check.why ?? ''}`,
        ]),
      ),
    )
  return parts
}

/** A bench file (the baseline, a run's results) as markdown */
export const resultsMarkdown = (file: BenchFile, options: MarkdownOptions) => {
  const { metrics } = file
  const scenarioOf = scenarioIn(options.scenarios)
  const order = [...new Set(options.scenarios.map(familyOf)), 'ratios']
  const ids = Object.keys(metrics)
  const current = ids.filter((id) => id.startsWith('ratios.') || scenarioOf(id) !== undefined)
  const isCurrent = new Set(current)
  const old = ids.filter((id) => !isCurrent.has(id))
  const sections = [
    "# The bench's results",
    `<!-- Written by \`pnpm bench:results\` from ${options.source}: not edited by hand -->`,
    options.baseline
      ? `The committed baseline ([\`${options.source}\`](${options.source})), which every \`pnpm bench\` is compared ` +
        `with: each scenario as its last \`pnpm bench:update\` measured it. How the numbers are made and how to ` +
        `read them: [the bench's README](${options.readme}). \`pnpm bench:update\` writes this page with the baseline.`
      : `One run's results ([\`${options.source}\`](${options.source})). How the numbers are made and how to read ` +
        `them: [the bench's README](${options.readme}).`,
    header(file, options),
  ]

  const lead = leadTables(file)
  if (!lead.length && old.length)
    sections.push(
      "> This file is from before the bench had scenarios: its numbers are the old suites' (below), and the tables " +
        'by mode, page and worker count come with the next `pnpm bench:update`.',
    )
  sections.push(...lead.map((table) => tableSection(table, '##')))

  // A row per load scenario, by family; what the rows leave out goes with the other metrics
  const shown = new Set<string>()
  const loads = options.scenarios.filter((scenario) => isLoad(metrics, scenario))
  if (loads.length) {
    sections.push(
      '## Every load scenario',
      'Each scenario that ran a CPU window or a ramp, a row each: its CPU window (CPU ms per view by party, millions ' +
        'of instructions per view, the resident memory, the p50 and p99 at its fixed rate in views/s, the new ' +
        'connections a view made, the bytes of a view) and its knee (views/s, with the p50 and p99 of the window ' +
        'before it).',
    )
    for (const [family, scenarios] of byFamily(loads, order)) {
      const { table, shown: used } = loadTable(file, family, scenarios)
      for (const id of used) shown.add(id)
      sections.push(
        `### ${table.title}`,
        markdownTable(table.columns, table.rows),
        ...(table.footnotes.length ? [table.footnotes.join('\\\n')] : []),
      )
    }
  }

  const others = current.filter((id) => !shown.has(id))
  if (others.length) {
    sections.push(
      loads.length ? '## Every other metric' : '## Every metric',
      "Gated: a change past its kind's tolerance in the wrong direction fails a run (the README's Regressions).",
    )
    for (const [family, members] of byFamily(others, order))
      sections.push(`### ${familyTitle(family)}`, metricTable(file, family, members, scenarioOf))
  }

  if (old.length) {
    sections.push(
      '## Before the scenarios',
      "Metrics of the bench's suites before it had scenarios: no run measures them any more, and the next " +
        '`pnpm bench:update` drops them.',
    )
    for (const [family, members] of byFamily(old, order))
      sections.push(
        `### \`${family}\``,
        metricTable(file, family, members, () => undefined),
      )
  }

  const notesParts = notes(file)
  if (notesParts.length)
    sections.push(options.baseline ? "## The last update's notes" : "## The run's notes", ...notesParts)
  return `${sections.join('\n\n')}\n`
}

/** Writes a bench file's markdown to `to`, its links relative to it */
export const writeResultsMarkdown = (
  file: BenchFile,
  {
    from,
    to,
    readme,
    baseline,
    scenarios,
  }: { from: string; to: string; readme: string; baseline: boolean; scenarios: readonly string[] },
) => {
  const relative = (target: string) => path.relative(path.dirname(to), target).split(path.sep).join('/')
  fs.mkdirSync(path.dirname(to), { recursive: true })
  fs.writeFileSync(to, resultsMarkdown(file, { scenarios, source: relative(from), baseline, readme: relative(readme) }))
}
