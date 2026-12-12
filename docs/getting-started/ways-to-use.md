# Ways to Use Mariner

Mariner builds each microfrontend into a JavaScript module, its [navigator](../guide/navigators). This page is about what comes next: how the app gets onto your page. There are six ways:

|                                                                       | Your page                                                            | Who makes the app's first HTML              | What you run                      |
| --------------------------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------- | --------------------------------- |
| [1. An island tag](#_1-an-island-tag)                                 | Any HTML: a static file, a CMS, a backend's template                 | The browser                                 | A static host                     |
| [2. Mounted from JavaScript](#_2-mounted-from-javascript)             | Your own script decides what shows, and when                         | The browser                                 | A static host                     |
| [3. HTML from the build](#_3-html-from-the-build)                     | Any HTML, a template or a static site                                | `sail build`, once                          | A static host                     |
| [4. Your Node server renders](#_4-your-node-server-renders)           | Express, Next.js, Nuxt, or a server of your own                      | Your server, in its own process             | Your server                       |
| [5. Your backend calls Mariner](#_5-your-backend-calls-mariner)       | Laravel, Rails, Django, Spring Boot, ASP.NET Core, Go, Phoenix, Axum | A Mariner server, when your backend asks it | Your backend and a Mariner server |
| [6. Mariner in front of your site](#_6-mariner-in-front-of-your-site) | Any site that sends HTML                                             | A Mariner server, as the page passes by     | A Mariner server, then your site  |

The first two run the app in the browser only. The other four put its HTML on the page first: that is [server rendering](../guide/server-rendering), which is **experimental**, so its APIs may change in a minor release.

The apps are written and built the same way for all six, so start with the simplest one that works for you. [Moving to server rendering](#from-the-browser-to-the-server) later does not mean starting again.

## Which One?

- **Not sure yet?** Take the [island tag](#_1-an-island-tag). It works on any page, and 3 to 6 use the same tag.
- **Your page is a JavaScript app already**, a shell that opens and closes parts of the screen? [Mount from JavaScript](#_2-mounted-from-javascript).
- **The app's content must be in the HTML**, for search engines or to show before any JavaScript loads?
  - It is the same for everyone, and changes only when you build: [let the build write it](#_3-html-from-the-build). A static host is still enough.
  - It depends on the visitor, or must be fresh: render it on a server, as below.
- **Your server runs on Node?** [Let it render](#_4-your-node-server-renders), with nothing else to run.
- **It is written in another language?** [Let it call Mariner](#_5-your-backend-calls-mariner), through the package for that language.
- **You would rather not add a package to it**, or there is none? [Put Mariner in front](#_6-mariner-in-front-of-your-site).

## 1. An Island Tag

One script, then a tag wherever an app goes:

```html
<script type="module" src="https://mfe.example.com/mariner-island.js"></script>

<mariner-island name="catalog" props='{"category":"compasses"}'>
  <p>Loading…</p>
</mariner-island>
```

The tag loads the app, mounts it with its props, updates it when they change and unmounts it when the tag is removed. Until the app has loaded, or if it fails, the page shows what is inside the tag. A backend's template writes the props ([with the right escaping for each engine](../guide/islands#from-a-server-template)).

- **You run** a static host with the output of `sail build`.
- **The visitor sees** the app once its JavaScript has loaded.
- **Read next:** [Islands](../guide/islands).

## 2. Mounted from JavaScript

Import the navigator and mount it where and when you like:

```html
<div id="catalog"></div>

<script type="module">
  import { navigator } from 'https://mfe.example.com/catalog/navigator.js'

  const catalog = navigator.mount('#catalog', { category: 'compasses' })
  catalog.update({ category: 'lanterns' }) // new props, same state
  catalog.unmount()
</script>
```

- **You run** a static host, as with the tag.
- **You decide** when the app loads, and what the page shows when it fails to.
- **Read next:** [Mounting, Updating and Unmounting](../guide/navigators#mounting-updating-and-unmounting).

## 3. HTML From the Build

`sail build --prerender` renders the apps while it builds them, and writes their HTML to files. Your page includes such a file:

```php
<script type="module" async src="/mfe/mariner-island.js"></script>

<?php readfile('dist/mfe/catalog/prerendered/compasses.html') ?>
```

The app's config lists what to render:

```ts
export default defineMarinerConfig({
  mariner: 'catalog',
  ssr: {
    prerender: [{ name: 'compasses', props: { category: 'compasses' } }],
  },
})
```

- **You run** a static host, as with the tag.
- **The visitor sees** the app at once, with no server that renders it. The browser takes the HTML over when the code arrives.
- **Keep in mind** that the HTML is as old as the build and the same for everyone. Build again when its data changes.
- **Read next:** [Prerendering](../guide/prerendering).

## 4. Your Node Server Renders

Your server loads the apps' server build and renders them in its own process, while it makes the page. The visitor gets the app's HTML at once, and the browser takes it over (hydrates it) when the code arrives.

::: code-group

```jsx [Next.js]
// app/shop/[category]/page.jsx
// app/mariner.js is yours: it calls createMariner()
import { MarinerIsland } from '../../mariner'

export default async function Shop({ params }) {
  const { category } = await params
  const props = { category }
  return <MarinerIsland name="catalog" props={props} fallback="Loading…" />
}
```

```vue [Nuxt]
<!-- app/pages/shop/[category].vue -->
<script setup lang="ts">
const route = useRoute()
</script>

<template>
  <MarinerIsland name="catalog" :props="{ category: route.params.category }" fallback="Loading…" />
</template>
```

```js [Express]
import express from 'express'
import { mariner } from 'mariner-fe/express'

const app = express()
app.set('view engine', 'ejs')
app.use(mariner({ dist: 'dist', rootBase: 'cdn', serve: true }))

// views/shop.ejs: <%- mariner.island('catalog', { category }) %>
app.get('/shop/:category', (req, res) => {
  res.render('shop', { category: req.params.category })
})
app.listen(3000)
```

:::

- **You run** your server, with the build's folder on its disk. There is no second server, and no request between two.
- **Keep in mind** that the rendering uses your server's CPU and memory. Next.js and Nuxt can ask a separate Mariner server instead, as a backend does in the next way.
- **Read next:** [Next.js](../guide/next), [Nuxt](../guide/nuxt), [Express](../guide/express), or [`createMarinerRenderer`](../guide/ssr-your-server) for any other server on Node, Bun or Deno.

## 5. Your Backend Calls Mariner

Your templates write the islands with a helper. Before the page goes out, the package asks a Mariner server for the apps' HTML:

::: code-group

```blade [Laravel]
@mariner('catalog', ['category' => $category], ['id' => 'catalog-1'])
```

```erb [Rails]
<%= mariner_island "catalog", { category: @category }, id: "catalog-1" do %>
  <p>Loading…</p>
<% end %>
```

```jinja [Python]
{{ mariner_island('catalog', {'category': category}, id='catalog-1') }}
```

```cshtml [ASP.NET Core]
<mariner-island name="catalog" props="new { category }" id="catalog-1">
  <p>Loading…</p>
</mariner-island>
```

:::

- **You run** your backend and, beside it, `sail serve --render`. The same Mariner server can give the browser the apps' files.
- **When Mariner is slow or down**, your page goes out anyway, and the islands start in the browser as in the first way.
- **Keep in mind** that each page with such islands makes a call to the Mariner server, and that the packages are not in their registries (Packagist, PyPI, RubyGems, …) yet: each guide shows how to install its own from the repository.
- **Read next:** [From Your Backend](../guide/backends), then your language's guide: [Laravel](../guide/laravel), [Python](../guide/python), [Rails](../guide/ruby), [Spring Boot](../guide/java), [ASP.NET Core](../guide/dotnet), [Go](../guide/go), [Phoenix](../guide/elixir), [Axum](../guide/rust), or the [render service](../guide/render-service) itself for another language.

## 6. Mariner in Front of Your Site

Your site writes plain island tags with `ssr`. Visitors reach Mariner first: it passes each request on to your site and renders the islands of the pages that come back.

```bash
sail build --all --rootBase mfe
sail serve --rootBase mfe --proxy http://localhost:8000   # your site
```

```html
<script type="module" async src="/mfe/mariner-island.js"></script>

<mariner-island name="catalog" ssr props='{"category":"compasses"}'>
  <p>Loading…</p>
</mariner-island>
```

- **You run** the Mariner server in front of your site. Your backend needs no package and makes no calls.
- **When an app fails to render**, the page goes out with that island left to the browser.
- **Keep in mind** that every request to your site passes through Mariner, so while it is down, so is the site. In the fifth way it is not.
- **Read next:** [Mariner in Front of the Site](../guide/proxy).

## From the Browser to the Server

To render an app that runs in the browser today, in the build or on a server:

1. Check that nothing it runs while it renders needs `window` or `document`: a server has neither.
2. Set [`ssr: true`](../guide/ssr-apps#ssr-true-and-the-server-build) in its `mariner.config`, so `sail build` also writes a version of it for the server.
3. Set up one of the ways 3 to 6.
4. Mark the island: the build's file, a helper or a component does it for you. In plain HTML behind Mariner you add `ssr` to the tag.

Go one app at a time: islands with and without server rendering [work on the same page](../guide/ssr-apps#rendered-and-client-only-islands-on-one-page).

::: warning
Add `ssr` to a tag in your HTML only when Mariner is in front of the page. With nothing to render it, the browser takes the "Loading…" inside for the app's own HTML.
:::

## More Than One App

These work in the browser in any of the six ways:

- **An app uses another's code:** `import { useCart } from 'navigator:cart'`. See [Imports Between Apps](../guide/virtual-modules).
- **An app shows another app**, whatever its framework: see [Islands Inside an App](../guide/islands#islands-inside-an-app).
- **Apps share state and events:** see [Lighthouse](../guide/lighthouse).
- **Apps share the page's URL and history:** see [Helm](../guide/helm).

Rendering on the server adds a few rules, such as an app inside another starting in the browser. Each guide has them.

## Where the Files Come From

In every way, the browser loads the apps' code from somewhere. A static host or a CDN is enough when the apps' data is [built in](../guide/cargo#cargo-modes) and everyone gets the same release. You need a server for data that is fresh on each request, or to give a new release to some visitors first ([a canary](../guide/releases#canary)):

| Server                                                                       | Use it when                                                                                      |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| [`sail serve`](../guide/serve-mode)                                          | You want it ready-made. With `--render` or `--proxy` the same server does the fifth or sixth way |
| [The Nitro module](../guide/nitro) (experimental)                            | You deploy to Cloudflare Workers or another host Nitro supports                                  |
| [`createMarinerHandler`](../guide/serve-mode#the-handler-in-your-own-server) | Your own Node, Bun or Deno server should answer these URLs too                                   |

## While You Develop

[`sail dev`](../guide/dev-server) takes the place of the build and of the Mariner server:

| Way                           | In development                                                                                                             |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| An island tag, or JavaScript  | Load the scripts from `http://localhost:3000`, [`importmap.js`](../guide/dev-server#the-dev-import-map) first              |
| HTML from the build           | `sail dev` writes no files: show the app with an island tag. Its [preview page](../guide/preview) renders it on the server |
| Your Node server renders      | Next.js and Nuxt find the running `sail dev` themselves. For Express, put `sail dev --proxy` in front                      |
| Your backend calls Mariner    | Give the package [`sail dev`'s address](../guide/backends#while-you-develop) instead of the Mariner server's               |
| Mariner in front of your site | [`sail dev --proxy http://localhost:8000`](../guide/proxy#in-development-sail-dev-proxy)                                   |

You can also work on an app with no page of your own: every app has a [preview page](../guide/preview).
