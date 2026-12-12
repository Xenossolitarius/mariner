// The bench's one k6 script (k6 2.x, plain JavaScript): page views at an arrival rate, as lib/k6.ts plans them.
//
//   k6 run --quiet --no-usage-report bench/k6/views.js     (BENCH_PLAN: the plan's JSON file, BENCH_OUT: the result's)
//
// A view is one or more requests sent together when the view is due (a page, or the render call, and the files the
// browser asks for next): its time is the slowest part's, from when it was sent (blocked, connecting, sending, waiting
// and receiving) to its last byte; its TTFB the first part's `waiting` (http_req_waiting). A view fails when a part
// fails, answers another status or lacks one of its `expect` marks (the islands' rendered HTML, the page's end).
//
// Each k6 scenario of the plan runs one of its views (`viewOf`); the summary keeps every scenario's views apart, and
// with `buckets` the ramp's per bucket of time (a view counts in the bucket it was sent in), which lib/k6.ts reads for
// the knee. `buckets.abortBad`: a bucket from `abortFrom` on whose views are mostly slow or failed stops the run (far
// past the knee: the rest of the ramp would measure nothing but an overload); `cap`: the run stops after that many views
// of a scenario (Laravel's render calls each open a connection: the ports they hold)
import http from 'k6/http'
import exec from 'k6/execution'
import { Rate, Trend } from 'k6/metrics'

const plan = JSON.parse(open(__ENV.BENCH_PLAN))

const viewMs = new Trend('view_ms', true)
const viewTtfb = new Trend('view_ttfb', true)
const viewFailed = new Rate('view_failed')
const viewSlow = new Rate('view_slow')
const viewBad = new Rate('view_bad')

/** Every scenario's and every bucket's figures in the summary: k6 keeps a tagged sub-metric only for a threshold */
const thresholds = {}
const keep = (metric) => {
  thresholds[metric] = [metric.startsWith('view_ms') || metric.startsWith('view_ttfb') ? 'max>=0' : 'rate>=0']
}
for (const name of Object.keys(plan.scenarios)) {
  for (const metric of ['view_ms', 'view_ttfb', 'view_failed', 'view_slow']) keep(`${metric}{scenario:${name}}`)
  thresholds[`dropped_iterations{scenario:${name}}`] = ['count>=0']
}
const buckets = plan.buckets
if (buckets)
  for (let index = 0; index < buckets.count; index++) {
    for (const metric of ['view_ms', 'view_failed', 'view_slow']) keep(`${metric}{b:${index}}`)
    if (buckets.abortBad && index >= buckets.abortFrom)
      thresholds[`view_bad{b:${index}}`] = [
        { threshold: `rate<${buckets.abortBad}`, abortOnFail: true, delayAbortEval: '1s' },
      ]
  }

export const options = {
  scenarios: plan.scenarios,
  thresholds,
  discardResponseBodies: true,
  // Every part of a view at once, each on a connection of its own (kept alive between the VU's views)
  batch: 64,
  batchPerHost: 64,
  summaryTrendStats: ['count', 'med', 'p(95)', 'p(99)', 'max'],
  systemTags: ['scenario', 'status', 'error_code'],
  noConnectionReuse: false,
  insecureSkipTLSVerify: true,
}

/** A part's path, with `variants` one of that many values of `v` drawn per view (the cached scenarios' pages) */
const pathOf = (part) =>
  part.variants
    ? `${part.path}${part.path.includes('?') ? '&' : '?'}v=${Math.floor(Math.random() * part.variants)}`
    : part.path

const requestOf = (part) => [
  part.method ?? 'GET',
  plan.base + pathOf(part),
  part.body ?? null,
  {
    // The server's name as the bench's other clients send it (the base may be an address: lib/k6.ts)
    headers: plan.host ? { host: plan.host, ...part.headers } : (part.headers ?? {}),
    timeout: plan.timeout,
    redirects: 0,
    responseType: part.expect ? 'text' : 'none',
  },
]

const failed = (part, response) => {
  if (response.error_code || response.status !== (part.status ?? 200)) return true
  if (!part.expect) return false
  const body = response.body ?? ''
  return part.expect.some((mark) => !body.includes(mark))
}

export function view() {
  const scenario = exec.scenario
  if (plan.cap && scenario.name === plan.cap.scenario && scenario.iterationInTest >= plan.cap.views)
    exec.test.abort(`cap: ${plan.cap.views} views`)
  const due = Date.now()
  const page = plan.views[plan.viewOf[scenario.name]]
  const responses =
    page.parts.length === 1 ? [http.request(...requestOf(page.parts[0]))] : http.batch(page.parts.map(requestOf))
  let ms = 0
  let bad = false
  for (let index = 0; index < responses.length; index++) {
    const { timings } = responses[index]
    ms = Math.max(ms, timings.blocked + timings.connecting + timings.tls_handshaking + timings.duration)
    if (failed(page.parts[index], responses[index])) bad = true
  }
  const tags = {}
  if (buckets && scenario.name === buckets.scenario)
    tags.b = String(Math.floor((due - scenario.startTime) / buckets.ms))
  viewMs.add(ms, tags)
  if (page.ttfb) viewTtfb.add(responses[0].timings.waiting, tags)
  viewFailed.add(bad, tags)
  viewSlow.add(ms > plan.slow, tags)
  viewBad.add(bad || ms > plan.slow, tags)
}

export function handleSummary(data) {
  return { [__ENV.BENCH_OUT]: JSON.stringify({ state: data.state, metrics: data.metrics }) }
}
