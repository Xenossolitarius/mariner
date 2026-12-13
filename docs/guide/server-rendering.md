# Server Rendering

Without server rendering, an app's place on the page stays empty (or shows your "Loading…") until its code has loaded. With it, the page arrives with the app's HTML already inside its tag. The visitor sees it at once, and the app takes over that HTML when its code is there.

<PageViews />

You need it when search engines must find an app's content in the HTML, or when visitors should see it before any JavaScript runs. Otherwise an [island tag](./islands) is enough.

You keep your page. Mariner renders the apps in it, never the whole document.

::: warning Experimental
Server rendering works in all the setups below and is tested in each, but its APIs may change in a minor release.
:::

## Try It

Create an app that renders on the server:

```bash
sail create catalog --framework vue --ssr
cd catalog && npm install
npx sail dev
```

Then open its [preview page](./ssr-apps#in-the-dev-preview-pages), `http://localhost:3000/_preview/catalog`. You need no backend for this: `sail dev` renders the app, the app takes over in the browser, and the panel lists anything the two did differently.

For an app you already have, the switch is one line:

```ts
// mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'

export default defineMarinerConfig({
  mariner: 'catalog',
  ssr: true,
})
```

[Preparing an App](./ssr-apps) has what to check in its code.

## Pick a Setup

Who renders the apps of your real page depends on where the page comes from. These are [ways](../getting-started/ways-to-use) 3 to 6:

| Your page comes from                            | Setup                                                                                                                                      |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| A Node server                                   | It renders the islands in its own process: [Next.js](./next), [Nuxt](./nuxt), [Express](./express) or [your own server](./ssr-your-server) |
| A backend in another language                   | It asks a Mariner server: [From Your Backend](./backends), with a package for eight of them                                                |
| Anywhere, and the HTML can be the same for all  | No server: [the build writes it](./prerendering), and your page includes the file                                                          |
| Any site, with as little work in it as possible | [Mariner stands in front of it](./proxy) and renders the islands of the pages that pass                                                    |

## When an App Fails

The page still works. An app that throws or takes too long leaves its tag with the fallback you wrote, and the app starts in the browser as it would without server rendering. The other apps are not affected.

## Find What You Need

| You want to                                                                                 | Read                                                                                                                               |
| ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Make an app render on a server: its CSS, its cargo, imports of other apps, plain JavaScript | [Preparing an App](./ssr-apps)                                                                                                     |
| Use Lighthouse, Helm, vue-router, Pinia, React Router or TanStack Router there              | [State, Routes and Forms](./ssr-state-and-routes)                                                                                  |
| Redirect from an app, or handle a form before its code has loaded                           | [An island's redirect](./ssr-state-and-routes#an-island-s-redirect), [Forms and actions](./ssr-state-and-routes#forms-and-actions) |
| Give an app data your backend already has                                                   | [Cargo From the Backend](./ssr-cargo)                                                                                              |
| Send the page before its slowest app has rendered                                           | [Streamed Pages](./ssr-streaming)                                                                                                  |
| Render an island once for many visitors                                                     | [Caching per Microfrontend](./ssr-caching)                                                                                         |
| Use every core, add health checks, deploy to Kubernetes, connect over a Unix socket         | [Running a Render Server](./ssr-production)                                                                                        |
| Call Mariner over HTTP yourself                                                             | [The Render Service Over HTTP](./render-service)                                                                                   |

## Advanced

### What Happens for a Page View

1. **The build** wrote a second version of each app, for a server. That is what `ssr: true` asks for.
2. **For each page view**, Mariner picks every app's [release](./releases), runs its [cargo](./cargo) once and renders its islands.
3. **The page goes out** with the HTML in its islands. Its `<head>` holds each app's CSS and the data the apps rendered with.
4. **In the browser**, each island loads the app's code from the same release. The framework takes over the elements it finds instead of making them again: the island **hydrates**.

This is what the browser gets:

```html
<head>
  <link rel="stylesheet" href="https://cdn.example.com/cdn/catalog/style-Vb2kq0sT.css" data-mariner-css="catalog" />
  <script type="application/json" data-mariner="cargo" data-app="catalog">
    { "products": ["…"] }
  </script>
  <script type="module" async src="https://cdn.example.com/cdn/mariner-island.js"></script>
</head>
<body>
  <mariner-island ssr name="catalog" src="https://cdn.example.com/cdn/catalog/navigator-Hk3xQ9aB.js">
    <ul class="products">
      <li>Compass</li>
    </ul>
  </mariner-island>
</body>
```

### Limits

- **An app inside another app** starts in the browser: the server sends its fallback ([Islands inside an app](./ssr-apps#islands-inside-an-app-are-client-only)).
- **Routers**: Helm's route tables, vue-router, React Router, and TanStack Router for React render on the server. An app on another router starts in the browser.
- **The status is your server's**: an app that shows "not found" does not make the page a `404`, and an app's redirect is the page's only [when you ask for it](./ssr-state-and-routes#an-island-s-redirect).
- **On the Nitro module**, the apps' server code is part of the server build, so a new release of an app needs a new build of the server ([Nitro](./nitro#server-rendering)).
