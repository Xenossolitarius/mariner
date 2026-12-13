# Bun and Deno

Mariner is developed on Node, and it runs on [Bun](https://bun.sh) and [Deno](https://deno.com) too. That goes for the CLI (`sail build`, `sail dev`, `sail serve`), for Mariner's handler and renderer in a server of your own ([`mariner-fe/server`](../api/server/)), and for the servers [Nitro](./nitro) and [Nuxt](./nuxt) build.

You need this page when you run any of those on Bun or Deno. With Node you can skip it. Mariner's tests run on Bun 1.4 and Deno 2.9.

## Starting `sail`

`sail` is a Node script, so Bun runs it with Node unless you ask otherwise:

| Command                                             | Runs on |
| --------------------------------------------------- | ------- |
| `bunx sail build`, or `bun run build` (a script)    | Node    |
| `bunx --bun sail build`, or `bun --bun run build`   | Bun     |
| `deno task build` (a script of your `package.json`) | Deno    |
| `deno run -A npm:mariner-fe build`                  | Deno    |

The cargo functions run in the same runtime as `sail`, so a `cargo.ts` that uses `Bun.file()` or `Deno.readTextFile()` needs the commands that run on it.

**Build with one runtime.** Deno's output is Node's, byte for byte. Bun's is the same code, but an app with a dynamic `import()` gets another content hash. So an unchanged app built on Node today and on Bun tomorrow would count as a new [release](./releases). The reason is Vite: it writes one of its own functions into that app's code as text, and Bun prints a function's text differently.

## Your Own Server

Both take Mariner's handler, the function `sail serve` runs, as it is:

::: code-group

```ts [Bun]
import { createMarinerHandler } from 'mariner-fe/server'
Bun.serve({ port: 4200, fetch: createMarinerHandler({ dist: './dist', rootBase: 'cdn' }) })
```

```ts [Deno]
import { createMarinerHandler } from 'npm:mariner-fe/server'
Deno.serve({ port: 4200 }, createMarinerHandler({ dist: './dist', rootBase: 'cdn' }))
```

:::

Your built apps are then under `http://localhost:4200/cdn/`. The options are in the [API reference](../api/server/).

## Nitro and Nuxt

Build for the runtime with its own preset, then run the output on it:

|                         | Bun                                | Deno                                   |
| ----------------------- | ---------------------------------- | -------------------------------------- |
| [Nitro module](./nitro) | `preset: 'bun'`                    | `preset: 'deno-server'`                |
| [Nuxt](./nuxt)          | `NITRO_PRESET=bun nuxt build`      | `NITRO_PRESET=deno_server nuxt build`  |
| Run                     | `bun run .output/server/index.mjs` | `deno run -A .output/server/index.mjs` |

- **With `proxy`, do not run the Nitro module's `node` output there**: crossws, which passes the site's WebSockets on, refuses its Node version on Bun and Deno.
- **On Deno, start a Nuxt 4 server by its real path.** Through a symbolic link it does not start, and neither does a Nuxt app without Mariner.

## Advanced

### What Differs

| What                                                     | On Bun                                                                                                                | On Deno                                  |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| `sail serve --workers`                                   | Runs. On macOS one worker gets every connection, so workers bring nothing there                                       | As on Node                               |
| `sail serve --socket` with `--workers`                   | Refused, with a message: its workers cannot share a Unix socket. One process on a socket works                        | As on Node                               |
| `--socket-buffer`, `socketBuffer`                        | The system's buffers stay, with one warning: raising them needs `node:ffi`, which only Node 26 has. `off` silences it | The same                                 |
| [Mariner in front of the site](./proxy): how it is asked | Bun's `fetch`                                                                                                         | Deno's `fetch`; undici for a Unix socket |

Deno may print one line about `request.signal` in `Deno.serve`. It changes nothing for Mariner.

The [server modules](./ssr-apps#ssr-true-and-the-server-build) of `ssr` apps use no Node API, so they render the same on all three.

### What Is Tested

Mariner's integration tests run on both:

- `sail build` compared with Node's output file by file; `sail serve` with `--proxy`, `--render`, `--workers` and `--socket`; `sail dev --proxy`; the handler under `Bun.serve` and `Deno.serve`
- The Nitro module's `bun` and `deno-server` outputs: pages rendered and streamed, the site's WebSockets, a stop by `SIGTERM`
- Nuxt 4 and 5 built with each preset: the islands rendered in the server's process, the build served by it (`serve: true`)

The browser tests (hydration, streaming, Express, Next.js, Nuxt) run on Node. They were also run by hand with their servers on Bun and on Deno, all but the Nitro module's in front of a site, and found no difference in a page.

Not tried: `sail create`'s questions, and Windows.
