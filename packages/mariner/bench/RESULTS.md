# The bench's results

<!-- Written by `pnpm bench:results` from baseline.json: not edited by hand -->

The committed baseline ([`baseline.json`](baseline.json)), which every `pnpm bench` is compared with: each scenario as its last `pnpm bench:update` measured it. How the numbers are made and how to read them: [the bench's README](README.md). `pnpm bench:update` writes this page with the baseline.

- **Machine**: Apple M5, 10 cores · darwin 27.2.0, arm64 · Node v26.14.0 · PHP 8.6.0
- **Last updated**: 2026-12-09 at `cb3d9b3+dirty`, 3 rounds

> This file is from before the bench had scenarios: its numbers are the old suites' (below), and the tables by mode, page and worker count come with the next `pnpm bench:update`.

## Every metric

Gated: a change past its kind's tolerance in the wrong direction fails a run (the README's Regressions).

### Sizes

| metric                    |     value | gated |
| ------------------------- | --------: | ----- |
| buoy.navigator.gzip       |   2,751 B | yes   |
| buoy.navigator.raw        |   6,202 B | yes   |
| buoy.server.raw           |   4,717 B | yes   |
| helm.gzip                 |   7,422 B | yes   |
| helm.min                  |  18,079 B | yes   |
| island.gzip               |   4,075 B | yes   |
| island.raw                |  10,177 B | yes   |
| lighthouse.gzip           |   4,823 B | yes   |
| lighthouse.min            |  11,602 B | yes   |
| logbook.navigator.gzip    |   4,484 B | yes   |
| logbook.navigator.raw     |  10,400 B | yes   |
| logbook.server.raw        | 501,803 B | yes   |
| package.nitro-proxy.all   |  51,379 B | yes   |
| package.nitro-render.all  | 165,911 B | yes   |
| package.nitro-runtime.all | 105,359 B | yes   |
| package.server.all        | 271,521 B | yes   |
| package.server.startup    | 213,346 B | yes   |
| shared.react-19.gzip      |   4,133 B |       |
| shared.react-dom-19.gzip  |  65,546 B |       |
| shared.vue-3.gzip         |  44,443 B |       |
| tides.navigator.gzip      |   5,871 B | yes   |
| tides.navigator.raw       |  13,501 B | yes   |
| tides.server.raw          | 217,558 B | yes   |

### In process

| metric                 |      value | gated |
| ---------------------- | ---------: | ----- |
| render.buoy.p50        |   0.045 ms | yes   |
| render.buoy.p95        |   0.059 ms |       |
| render.heavy.p50       |    25.7 ms | yes   |
| render.heavy.p95       |    27.0 ms |       |
| render.logbook.p50     |   0.068 ms | yes   |
| render.logbook.p95     |   0.113 ms |       |
| render.medium.p50      |    5.18 ms | yes   |
| render.medium.p95      |    5.46 ms |       |
| render.ten-cargo.p50   |   0.277 ms | yes   |
| render.ten-cargo.p95   |   0.448 ms |       |
| render.ten.p50         |   0.317 ms | yes   |
| render.ten.p95         |   0.498 ms |       |
| render.three-cargo.p50 |   0.159 ms | yes   |
| render.three-cargo.p95 |   0.197 ms |       |
| render.three.p50       |   0.195 ms | yes   |
| render.three.p95       |   0.223 ms |       |
| render.tides.p50       |   0.102 ms | yes   |
| render.tides.p95       |   0.125 ms |       |
| scan.500k.p50          |    1.05 ms |       |
| scan.500k.throughput   | 466.9 MB/s | yes   |
| scan.50k.p50           |   0.105 ms |       |
| scan.50k.throughput    | 467.7 MB/s | yes   |
| stream.three.end.p50   |   0.203 ms | yes   |
| stream.three.start.p50 |   0.043 ms | yes   |

### `sail dev`

| metric             |   value | gated |
| ------------------ | ------: | ----- |
| proxy-buffered.p50 | 5.51 ms | yes   |
| proxy-buffered.p95 | 8.76 ms |       |
| proxy-buffered.p99 | 9.61 ms |       |
| render-three.p50   | 5.48 ms | yes   |
| render-three.p95   | 7.23 ms |       |
| render-three.p99   | 8.77 ms |       |

### Ratios

| metric                                  |  value | gated |
| --------------------------------------- | -----: | ----- |
| browser.slow-any-order-fcp-vs-buffered  |  0.02× |       |
| browser.ssr-vs-client-mounted           |  1.08× | yes   |
| capacity.hol.w1.loaded-vs-idle          | 49.52× |       |
| capacity.hol.w4.loaded-vs-idle          |  3.28× |       |
| capacity.nitro.cluster4-vs-node         |  1.60× |       |
| capacity.proxy-any-order.heavy.w2-vs-w1 |  1.80× |       |
| capacity.proxy-any-order.heavy.w4-vs-w1 |  3.60× |       |
| capacity.proxy-any-order.heavy.w8-vs-w1 |  4.80× |       |
| capacity.proxy-any-order.light.w2-vs-w1 |  1.64× |       |
| capacity.proxy-any-order.light.w4-vs-w1 |  2.18× |       |
| capacity.proxy-any-order.light.w8-vs-w1 |  1.09× |       |
| capacity.proxy-buffered.heavy.w2-vs-w1  |  1.60× |       |
| capacity.proxy-buffered.heavy.w4-vs-w1  |  3.20× |       |
| capacity.proxy-buffered.heavy.w8-vs-w1  |  6.40× |       |
| capacity.proxy-buffered.light.w2-vs-w1  |  1.54× |       |
| capacity.proxy-buffered.light.w4-vs-w1  |  2.15× |       |
| capacity.proxy-buffered.light.w8-vs-w1  |  1.85× |       |
| capacity.render.heavy.w2-vs-w1          |  1.80× |       |
| capacity.render.heavy.w4-vs-w1          |  3.20× |       |
| capacity.render.heavy.w8-vs-w1          |  4.80× |       |
| capacity.render.light.w2-vs-w1          |  1.38× |       |
| capacity.render.light.w4-vs-w1          |  2.50× |       |
| capacity.render.light.w8-vs-w1          |  2.00× |       |
| dev.render-vs-build                     | 20.46× |       |
| http.render-ten-vs-three                |  1.62× | yes   |
| http.render-three-vs-static             |  3.20× | yes   |
| in-process.cargo-vs-run                 |  0.82× | yes   |
| in-process.ten-vs-three                 |  1.63× | yes   |
| laravel.buffered-vs-plain               |  1.39× | yes   |
| laravel.proxy-vs-buffered               |  0.91× | yes   |
| nitro.buffered-vs-proxy                 |  0.88× | yes   |
| proxy.any-order-ttfb-vs-buffered        |  0.42× | yes   |
| proxy.buffered-vs-render                |  1.52× | yes   |
| proxy.buffered-vs-site                  | 11.52× |       |
| proxy.client-vs-site                    |  3.65× |       |
| proxy.in-order-ttfb-vs-buffered         |  0.43× | yes   |
| proxy.json-vs-site                      |  3.09× |       |

## Before the scenarios

Metrics of the bench's suites before it had scenarios: no run measures them any more, and the next `pnpm bench:update` drops them.

### `browser`

| metric                 |   value | gated |
| ---------------------- | ------: | ----- |
| any-order.fcp          | 14.0 ms | yes   |
| any-order.lcp          | 14.0 ms | yes   |
| any-order.mounted      | 35.9 ms | yes   |
| buffered.fcp           | 24.0 ms | yes   |
| buffered.lcp           | 24.0 ms | yes   |
| buffered.mounted       | 39.9 ms | yes   |
| client.fcp             | 16.0 ms | yes   |
| client.lcp             | 16.0 ms | yes   |
| client.mounted         | 36.8 ms | yes   |
| in-order.fcp           | 12.0 ms | yes   |
| in-order.lcp           | 12.0 ms | yes   |
| in-order.mounted       | 35.8 ms | yes   |
| slow-any-order.fcp     | 16.0 ms | yes   |
| slow-any-order.lcp     | 16.0 ms | yes   |
| slow-any-order.mounted |  609 ms | yes   |
| slow-buffered.fcp      |  644 ms | yes   |
| slow-buffered.lcp      |  644 ms | yes   |
| slow-buffered.mounted  |  668 ms | yes   |
| slow-client.fcp        | 16.0 ms | yes   |
| slow-client.lcp        | 16.0 ms | yes   |
| slow-client.mounted    |  616 ms | yes   |
| slow-in-order.fcp      | 12.0 ms | yes   |
| slow-in-order.lcp      |  632 ms | yes   |
| slow-in-order.mounted  |  657 ms | yes   |

### `nitro`

| metric            |       value | gated |
| ----------------- | ----------: | ----- |
| buffered.c16.p50  |     3.47 ms |       |
| buffered.c16.p99  |     7.45 ms |       |
| buffered.c16.rps  | 4,166 req/s |       |
| buffered.p50      |    0.359 ms | yes   |
| buffered.p95      |    0.425 ms |       |
| buffered.p99      |    0.938 ms |       |
| in-order.p50      |    0.395 ms | yes   |
| in-order.p95      |    0.458 ms |       |
| in-order.p99      |    0.974 ms |       |
| in-order.ttfb.p50 |    0.394 ms | yes   |
| in-order.ttfb.p95 |    0.457 ms |       |

### `laravel`

| metric                |   value | gated |
| --------------------- | ------: | ----- |
| buffered.p50          | 4.01 ms | yes   |
| buffered.p95          | 4.64 ms |       |
| buffered.p99          | 5.49 ms |       |
| calls-app.p50         | 4.45 ms | yes   |
| calls-app.p95         | 5.19 ms |       |
| calls-app.p99         | 6.34 ms |       |
| in-order.p50          | 4.17 ms | yes   |
| in-order.p95          | 4.60 ms |       |
| in-order.p99          | 5.71 ms |       |
| in-order.ttfb.p50     | 3.04 ms | yes   |
| in-order.ttfb.p95     | 3.27 ms |       |
| plain.p50             | 2.88 ms | yes   |
| plain.p95             | 3.12 ms |       |
| plain.p99             | 3.70 ms |       |
| proxy-stream.p50      | 3.70 ms | yes   |
| proxy-stream.p95      | 4.32 ms |       |
| proxy-stream.p99      | 5.20 ms |       |
| proxy-stream.ttfb.p50 | 3.26 ms | yes   |
| proxy-stream.ttfb.p95 | 3.66 ms |       |
| proxy.p50             | 3.63 ms | yes   |
| proxy.p95             | 4.30 ms |       |
| proxy.p99             | 5.20 ms |       |
| stream.p50            | 4.19 ms | yes   |
| stream.p95            | 5.14 ms |       |
| stream.p99            | 6.89 ms |       |
| stream.ttfb.p50       | 3.05 ms | yes   |
| stream.ttfb.p95       | 3.45 ms |       |

### `capacity`

| metric                       |        value | gated |
| ---------------------------- | -----------: | ----- |
| hol.w1.idle.ttfb.p50         |      2.15 ms |       |
| hol.w1.idle.ttfb.p99         |      3.22 ms |       |
| hol.w1.loaded.ttfb.p50       |      1.83 ms |       |
| hol.w1.loaded.ttfb.p99       |       160 ms |       |
| hol.w4.idle.ttfb.p50         |      2.71 ms |       |
| hol.w4.idle.ttfb.p99         |      3.66 ms |       |
| hol.w4.loaded.ttfb.p50       |      1.38 ms |       |
| hol.w4.loaded.ttfb.p99       |      12.0 ms |       |
| nitro.cluster4.light         |  6,000 req/s | yes   |
| nitro.cluster4.light.p50     |      1.60 ms |       |
| nitro.cluster4.light.p99     |      4.73 ms |       |
| nitro.node.light             |  3,750 req/s | yes   |
| nitro.node.light.p50         |      1.63 ms |       |
| nitro.node.light.p99         |      6.64 ms |       |
| proxy-any-order.heavy.w1     |     39 req/s | yes   |
| proxy-any-order.heavy.w1.p50 |      27.0 ms |       |
| proxy-any-order.heavy.w1.p99 |      51.0 ms |       |
| proxy-any-order.heavy.w2     |     70 req/s | yes   |
| proxy-any-order.heavy.w2.p50 |      52.5 ms |       |
| proxy-any-order.heavy.w2.p99 |      93.9 ms |       |
| proxy-any-order.heavy.w4     |    141 req/s | yes   |
| proxy-any-order.heavy.w4.p50 |      45.7 ms |       |
| proxy-any-order.heavy.w4.p99 |      83.1 ms |       |
| proxy-any-order.heavy.w8     |    188 req/s |       |
| proxy-any-order.heavy.w8.p50 |      30.8 ms |       |
| proxy-any-order.heavy.w8.p99 |      52.5 ms |       |
| proxy-any-order.light.w1     |  2,750 req/s | yes   |
| proxy-any-order.light.w1.p50 |      2.33 ms |       |
| proxy-any-order.light.w1.p99 |      11.0 ms |       |
| proxy-any-order.light.w2     |  4,500 req/s | yes   |
| proxy-any-order.light.w2.p50 |      2.46 ms |       |
| proxy-any-order.light.w2.p99 |      15.8 ms |       |
| proxy-any-order.light.w4     |  6,000 req/s | yes   |
| proxy-any-order.light.w4.p50 |      5.28 ms |       |
| proxy-any-order.light.w4.p99 |      50.0 ms |       |
| proxy-any-order.light.w8     |  3,000 req/s |       |
| proxy-any-order.light.w8.p50 |      1.80 ms |       |
| proxy-any-order.light.w8.p99 |      4.59 ms |       |
| proxy-buffered.heavy.w1      |     39 req/s | yes   |
| proxy-buffered.heavy.w1.p50  |      26.7 ms |       |
| proxy-buffered.heavy.w1.p99  |      55.0 ms |       |
| proxy-buffered.heavy.w2      |     63 req/s | yes   |
| proxy-buffered.heavy.w2.p50  |      32.3 ms |       |
| proxy-buffered.heavy.w2.p99  |      64.5 ms |       |
| proxy-buffered.heavy.w4      |    125 req/s | yes   |
| proxy-buffered.heavy.w4.p50  |      40.9 ms |       |
| proxy-buffered.heavy.w4.p99  |      61.2 ms |       |
| proxy-buffered.heavy.w8      |    250 req/s |       |
| proxy-buffered.heavy.w8.p50  |      40.6 ms |       |
| proxy-buffered.heavy.w8.p99  |      59.2 ms |       |
| proxy-buffered.light.w1      |  3,250 req/s | yes   |
| proxy-buffered.light.w1.p50  |      1.86 ms |       |
| proxy-buffered.light.w1.p99  |      9.36 ms |       |
| proxy-buffered.light.w2      |  5,000 req/s | yes   |
| proxy-buffered.light.w2.p50  |      1.87 ms |       |
| proxy-buffered.light.w2.p99  |      11.3 ms |       |
| proxy-buffered.light.w4      |  7,000 req/s | yes   |
| proxy-buffered.light.w4.p50  |      5.74 ms |       |
| proxy-buffered.light.w4.p99  |      36.5 ms |       |
| proxy-buffered.light.w8      |  6,000 req/s |       |
| proxy-buffered.light.w8.p50  |      4.62 ms |       |
| proxy-buffered.light.w8.p99  |      38.7 ms |       |
| proxy-buffered.mixed.w1      |    156 req/s | yes   |
| proxy-buffered.mixed.w1.p50  |      6.42 ms |       |
| proxy-buffered.mixed.w1.p99  |      9.03 ms |       |
| proxy-buffered.mixed.w4      |    563 req/s | yes   |
| proxy-buffered.mixed.w4.p50  |      7.58 ms |       |
| proxy-buffered.mixed.w4.p99  |      16.1 ms |       |
| render.heavy.w1              |     39 req/s | yes   |
| render.heavy.w1.p50          |      26.3 ms |       |
| render.heavy.w1.p99          |      37.3 ms |       |
| render.heavy.w2              |     70 req/s | yes   |
| render.heavy.w2.p50          |      41.9 ms |       |
| render.heavy.w2.p99          |      84.3 ms |       |
| render.heavy.w4              |    125 req/s | yes   |
| render.heavy.w4.p50          |      34.4 ms |       |
| render.heavy.w4.p99          |      56.5 ms |       |
| render.heavy.w8              |    188 req/s |       |
| render.heavy.w8.p50          |      30.8 ms |       |
| render.heavy.w8.p99          |      47.7 ms |       |
| render.light.w1              |  4,000 req/s | yes   |
| render.light.w1.p50          |      2.21 ms |       |
| render.light.w1.p99          |      19.0 ms |       |
| render.light.w2              |  5,500 req/s | yes   |
| render.light.w2.p50          |      1.46 ms |       |
| render.light.w2.p99          |      6.42 ms |       |
| render.light.w4              | 10,000 req/s | yes   |
| render.light.w4.p50          |      3.42 ms |       |
| render.light.w4.p99          |      23.6 ms |       |
| render.light.w8              |  8,000 req/s |       |
| render.light.w8.p50          |      3.05 ms |       |
| render.light.w8.p99          |      43.3 ms |       |

### `http`

| metric                 |        value | gated |
| ---------------------- | -----------: | ----- |
| render-stream.p50      |     0.288 ms | yes   |
| render-stream.p95      |     0.366 ms |       |
| render-stream.p99      |     0.777 ms |       |
| render-stream.ttfb.p50 |     0.096 ms | yes   |
| render-stream.ttfb.p95 |     0.134 ms |       |
| render-ten.c16.p50     |      6.11 ms |       |
| render-ten.c16.p99     |      10.5 ms |       |
| render-ten.c16.rps     |  2,600 req/s | yes   |
| render-ten.p50         |     0.433 ms | yes   |
| render-ten.p95         |     0.732 ms |       |
| render-ten.p99         |      1.21 ms |       |
| render-three.c16.p50   |      3.28 ms |       |
| render-three.c16.p99   |      5.12 ms |       |
| render-three.c16.rps   |  4,584 req/s | yes   |
| render-three.p50       |     0.268 ms | yes   |
| render-three.p95       |     0.331 ms |       |
| render-three.p99       |     0.794 ms |       |
| static.c16.p50         |     0.396 ms |       |
| static.c16.p99         |     0.805 ms |       |
| static.c16.rps         | 38,623 req/s | yes   |
| static.p50             |     0.084 ms | yes   |
| static.p95             |     0.098 ms |       |
| static.p99             |     0.195 ms |       |

### `proxy`

| metric             |        value | gated |
| ------------------ | -----------: | ----- |
| any-order.c16.p50  |      5.16 ms |       |
| any-order.c16.p99  |      10.3 ms |       |
| any-order.c16.rps  |  2,936 req/s | yes   |
| any-order.p50      |     0.393 ms | yes   |
| any-order.p95      |     0.573 ms |       |
| any-order.p99      |      1.13 ms |       |
| any-order.ttfb.p50 |     0.172 ms | yes   |
| any-order.ttfb.p95 |     0.223 ms |       |
| buffered-ten.p50   |     0.561 ms | yes   |
| buffered-ten.p95   |     0.944 ms |       |
| buffered-ten.p99   |      1.18 ms |       |
| buffered.c16.p50   |      4.35 ms |       |
| buffered.c16.p99   |      9.05 ms |       |
| buffered.c16.rps   |  3,477 req/s | yes   |
| buffered.p50       |     0.407 ms | yes   |
| buffered.p95       |     0.498 ms |       |
| buffered.p99       |      1.11 ms |       |
| client.c16.p50     |      1.10 ms |       |
| client.c16.p99     |      2.88 ms |       |
| client.c16.rps     | 12,636 req/s | yes   |
| client.p50         |     0.129 ms | yes   |
| client.p95         |     0.146 ms |       |
| client.p99         |     0.516 ms |       |
| in-order.c16.p50   |      5.17 ms |       |
| in-order.c16.p99   |      9.63 ms |       |
| in-order.c16.rps   |  2,932 req/s | yes   |
| in-order.p50       |     0.396 ms | yes   |
| in-order.p95       |     0.516 ms |       |
| in-order.p99       |      1.04 ms |       |
| in-order.ttfb.p50  |     0.173 ms | yes   |
| in-order.ttfb.p95  |     0.222 ms |       |
| json.p50           |     0.099 ms | yes   |
| json.p95           |     0.110 ms |       |
| json.p99           |     0.173 ms |       |
| site-json.p50      |     0.032 ms | yes   |
| site-json.p95      |     0.036 ms |       |
| site-json.p99      |     0.041 ms |       |
| site.c16.p50       |     0.172 ms |       |
| site.c16.p99       |     0.366 ms |       |
| site.c16.rps       | 81,023 req/s | yes   |
| site.p50           |     0.035 ms | yes   |
| site.p95           |     0.042 ms |       |
| site.p99           |     0.087 ms |       |
