# Prerendering

`sail build --prerender` renders your apps while it builds them, and writes their HTML to files. Any page can include such a file. The visitor sees the app at once, and the browser takes it over when its code arrives. No server renders anything, so a static host is enough.

<Diagram label="Way 3: the build renders the apps and writes their HTML, a static host serves it, and in the browser the apps take the HTML over.">
  <WayStrip :way="3" />
</Diagram>

Use it for what is the same for every visitor: headers, footers, product pages, docs. Mariner writes each app's part, and your page (a template, a static site, a CMS) puts it where it belongs.

::: warning Experimental
Prerendering is part of [server rendering](./server-rendering), which is experimental: what is here may change in a minor release.
:::

## Try It

**1. Let the app render on a server.** Set `ssr: true` in its `mariner.config` ([what that asks of its code](./ssr-apps)):

```ts
// catalog/mariner.config.ts
export default defineMarinerConfig({
  mariner: 'catalog',
  ssr: true,
  plugins: [vue()],
})
```

**2. Build with the flag:**

```bash
sail build --all --rootBase mfe --prerender
```

Beside the app's other files there is now its HTML:

```
dist/mfe/catalog/prerendered/default.html
dist/mfe/catalog/prerendered/default.json    # the same, as data
```

**3. Include the file in your page**, and load Mariner's runtime once:

```php
<script type="module" async src="/mfe/mariner-island.js"></script>

<?php readfile('dist/mfe/catalog/prerendered/default.html') ?>
```

The file holds everything the app needs on the page: its stylesheet, its data and its [island tag](./islands) with the HTML inside.

```html
<link rel="stylesheet" href="/mfe/catalog/style-Dq1Lm0Za.css" data-mariner-css="catalog" />
<script type="application/json" data-mariner="cargo" data-app="catalog">
  { "products": ["Compass"] }
</script>
<mariner-island id="catalog-default" name="catalog" src="/mfe/catalog/navigator-BxK2m9Qa.js" ssr data-mariner-rendered>
  <ul>
    <li>Compass</li>
  </ul>
</mariner-island>
```

### Prerendering or a Server

|                           | Prerendering                          | Rendering on a server               |
| ------------------------- | ------------------------------------- | ----------------------------------- |
| The HTML is made          | Once, in the build                    | For each page view                  |
| What you run              | A static host                         | Your server, or a Mariner server    |
| The data in it            | As it was at the build                | Fresh                               |
| It can differ per visitor | No                                    | Yes                                 |
| Good for                  | Headers, footers, product pages, docs | Carts, accounts, prices that change |

Both can be on one page: a prerendered header, and a cart your server renders.

<LiveDemo path="catalog/compass" title="A shop on a static host">

The demo's header, catalog and orders are HTML the build wrote, one page per route. No server renders them. Its Under the hood panel marks these apps as `hydrated`: they found their HTML on the page.

</LiveDemo>

## Putting It on the Page

Include the file **as it is**. A template engine must not read it as a template (an app's HTML may hold <code v-pre>{{</code>), and must not escape it:

::: code-group

```php [PHP]
<?php readfile('/srv/mfe/catalog/prerendered/default.html') ?>
```

```blade [Laravel]
{!! file_get_contents(base_path('dist/mfe/catalog/prerendered/default.html')) !!}
```

```erb [Rails]
<%= raw File.read(Rails.root.join('dist/mfe/catalog/prerendered/default.html')) %>
```

```nginx [nginx (SSI)]
# In the page: <!--# include virtual="/mfe/catalog/prerendered/default.html" -->
location / {
  ssi on;
}
```

```js [A static site's build]
import { readFileSync } from 'node:fs'

const catalog = readFileSync('dist/mfe/catalog/prerendered/default.html', 'utf8')
const page = template.replace('<!-- catalog -->', () => catalog)
```

:::

Your page is built somewhere else? The files are on your static host like every other one: fetch `https://mfe.example.com/catalog/prerendered/default.html`, and keep it a few minutes.

- **Load the runtime once**, however many apps the page includes: `mariner-island.js`, with `async`.
- **Apps on another origin** than the page need `--public-url https://mfe.example.com`, so the URLs in the HTML are absolute.
- **Two files of one app** on a page are fine. Both hold the app's stylesheet and data, which the browser uses once.
- **Other islands** go beside it as always: a prerendered header and a cart that starts in the browser work on one page.

## More Than One Version of an App

Without a list, an app is rendered once, as `default`. An app is often on several pages with different props, though. List them in its config, and each gets files of its own name:

```ts
export default defineMarinerConfig({
  mariner: 'header',
  ssr: {
    prerender: [
      { name: 'shop', props: { section: 'shop' } },
      { name: 'help', props: { section: 'help' } },
    ],
  },
})
```

This writes `header/prerendered/shop.html` and `header/prerendered/help.html`. `prerender: false` leaves an app out of `--prerender`, and an app without `ssr` is never part of it.

| Field     | What it is                                                                                                   |
| --------- | ------------------------------------------------------------------------------------------------------------ |
| `name`    | The file's name: letters, digits, `-`, `_` and `.`                                                           |
| `props`   | The app's props, as JSON. They are written on the tag too, so the browser starts with the same ones          |
| `url`     | The page's path, for an [app with routes](#apps-with-routes)                                                 |
| `cargo`   | The app's [cargo](./cargo) for this render, in place of a run                                                |
| `id`      | The island's `id` (default `{app}-{name}`). Two islands on one page need different ones                      |
| `loading` | When the island hydrates: `eager` (the default), `visible` or `idle`. Its HTML is on the page from the start |

The config is code, so the list can come from your data, or from [a database](#a-list-from-a-database):

```ts
import { products } from './src/products.ts'

export default defineMarinerConfig({
  mariner: 'catalog',
  ssr: { prerender: products.map(({ id }) => ({ name: id, props: { id } })) },
})
```

## The Data in It

The app's [cargo](./cargo), the data it fetches for itself, is in the HTML. Keep anything about a visitor out of it: the HTML is public and the same for everyone, and no render sees a cookie or a header.

Where the data comes from depends on the app's [cargo mode](./cargo#cargo-modes):

| Cargo mode          | The data in the files                                              |
| ------------------- | ------------------------------------------------------------------ |
| `build`             | What the build ran, as always                                      |
| `runtime`, `inline` | One run, in the build, for all the app's files. Nothing runs later |
| `page`              | The entry's `cargo`. Without one, `null`                           |

So a `runtime` app works on a static host this way: on these pages, the browser takes the data from the HTML. The build tells you which apps it did that for:

```
cargo in the prerendered HTML: catalog (runtime) (run once, now: build again for newer data)
```

## Keeping It Up to Date

**When the data changes**, build the app again with the flag, as often as you like:

```bash
sail build -n catalog --rootBase mfe --prerender
```

**When you release.** The files belong to the app's [release](./releases), and the HTML names that release's code:

- `sail rollback` and `sail promote` bring back the release's own HTML with its code.
- `--no-promote` leaves the files in the release (`_releases/{app}/{id}/prerendered/`) until it goes live.
- A build **without** `--prerender` removes the HTML of an app whose code changed, and warns: old HTML would not match the new code.

::: tip A page that copied the HTML
A static site's pages hold a copy of the file, which keeps loading the code it was made with. Build the site again after the app. Until then keep the app's earlier files: [`sail link --prune`](./building#sail-link) keeps the newest five releases of each app, and every one from the last 7 days.
:::

## In Development

[`sail dev`](./dev-server) answers the same URLs, `http://localhost:3000/mfe/catalog/prerendered/default.html` and `.json`. It writes nothing: each request renders the app from its source, so a page that includes the file by URL shows your last edit after a reload.

- For apps with routes, start it with the base your build has: `sail dev --all --rootBase mfe --prerender-base /shop`.
- A name that is not in the list answers `404` with the names that are. A render that fails answers `500` with the reason, which is in the terminal too.
- A page that reads the files from disk finds none. Let it fetch the URL in development, or show the app there with a plain [island tag](./islands).

## Advanced

### Apps With Routes

An app with [routes](./helm) renders the page its URL says. Give each entry the path, and the path your pages are under:

```ts
ssr: {
  prerender: [
    { name: 'list', url: '/catalog' },
    { name: 'compass', url: '/catalog/compass' },
  ],
}
```

```bash
sail build --all --rootBase mfe --prerender --prerender-base /shop
```

`compass.html` is then the app at `/shop/catalog/compass`, with its links under `/shop` and what its loaders gave: the browser does not load that data again. Include each file on the page of its path. From there the app navigates in the browser, without loading a page.

The app's `mariner-manifest.json` lists the files with their `url` (`ssr.prerendered`), so a script can write one page per route. [Harbor's build](https://github.com/Xenossolitarius/mariner/blob/main/scripts/build-showcase.mjs) does that for the [live demo](../examples/showcase).

- **A path no route of the app matches** gives an empty island. The build warns about it.
- **A page opened with a query** the file was not rendered for (`/shop/catalog?page=2`) shows the prerendered HTML first, then the app loads the data of the real URL.

### A List From a Database

Every `sail` command reads the config, so a list made there is made every time. Give a function instead. It is called only when the files are written, and by `sail dev` when you open one:

```ts
import postgres from 'postgres'

export default defineMarinerConfig({
  mariner: 'catalog',
  ssr: {
    prerender: async () => {
      const sql = postgres(process.env.DATABASE_URL!)
      try {
        const products = await sql`select id from products`
        return products.map(({ id }) => ({ name: `product-${id}`, props: { id } }))
      } finally {
        await sql.end()
      }
    },
  },
})
```

Close what you open, as here: an open connection keeps the build running after it is done. When the function fails, that app gets no files, the other apps get theirs, and the build exits with `1`.

### The JSON File

`{name}.json` is the same render in parts, in the shape the [render endpoint](./render-service) answers: `head` (the stylesheet and the data) and `islands[0]` (`attributes`, `html`). Use it when the stylesheet should go in the page's `<head>`, or when your code writes the tag itself:

```js
const { head, islands } = JSON.parse(readFileSync('dist/mfe/catalog/prerendered/default.json', 'utf8'))
```

### On the Static Host

Upload `dist/{rootBase}` as for [any build](./building). Two kinds of files are only for servers, and you can leave them out: `server-*.mjs` (and their maps) and `cargo.mjs`.

Serve `prerendered/` with `Cache-Control: no-cache`, like `navigator.js`: the names stay and the content changes. [`sail serve`](./serve-mode#caching) does.

### When Something Fails

A render that throws, or takes more than 30 seconds, writes no file. So does a cargo that throws: a page could not say that its data is missing. The other files are written, the build says what went wrong, and it exits with `1`.

A page whose file is missing can still show the app: write a plain [island tag](./islands) instead, and the app starts in the browser.

### Good to Know

- **The app renders as if on its own page**: it sees other apps' [Lighthouse](./lighthouse) beacons at their first value, as in [every server render](./ssr-state-and-routes#lighthouse-on-the-server).
- **An island inside the app** has its fallback in the HTML, and starts in the browser.
- **Canaries and overrides** do not change prerendered HTML: it is the live release, for every visitor. Other islands of the app on the page follow them as always, so leave an app you are testing this way out of it (`prerender: false`).
- **One `page` cargo per app and page.** Two files of one app with different `cargo` do not go on the same page: the browser reads one value per app.
- **A server in front renders what is left.** A page with prerendered HTML may pass through [Mariner's proxy](./proxy) or a [backend's package](./backends). They leave that island alone (`data-mariner-rendered` says so) and render the others.
- **Mariner's own servers do not use the files** in place of a render: when a backend or the proxy asks for an app, it is rendered. [Caching](./ssr-caching) is what spares those renders.
