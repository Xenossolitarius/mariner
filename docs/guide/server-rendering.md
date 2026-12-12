# Server Rendering

::: warning Experimental
Server rendering works in all the setups below and is tested in each, but its APIs may change in a minor release.
:::

A server-rendered app is on the page before its code loads. The page arrives with the app's HTML inside its island, the visitor sees it at once, and the island **hydrates** it in the browser: the framework takes over the elements it finds instead of making them again.

You keep your page. Mariner renders the islands in it, never the whole document.

## How It Works

1. **The build** writes a second version of each app, for a server. You ask for it with `ssr: true` in the app's `mariner.config`.
2. **For each page view**, Mariner picks every app's release, runs its [cargo](./cargo) once and renders its islands.
3. **The page goes out** with the HTML in its islands. Its `<head>` holds each app's CSS and the data the apps rendered with.
4. **In the browser**, each island loads the app's code from the same release and hydrates with the same data.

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

When something fails, the page still works. An app that throws or takes too long leaves its island with the fallback you wrote, and the app starts in the browser as it would without server rendering.

## Try It

Create an app that renders on the server, or set `ssr: true` in the `mariner.config` of one you have:

```bash
sail create catalog --framework vue --ssr
cd catalog && npm install
npx sail dev
```

Then open its [preview page](./ssr-apps#in-the-dev-preview-pages), `http://localhost:3000/_preview/catalog`. No backend is needed: `sail dev` renders the app, the page hydrates it, and the panel lists anything the two did differently.

## Pick a Setup

Who renders the islands of your real page depends on where it comes from ([Ways to Use Mariner](../getting-started/ways-to-use) compares them):

| Your page comes from                            | Setup                                                                                                                                      |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| A Node server                                   | It renders the islands in its own process: [Next.js](./next), [Nuxt](./nuxt), [Express](./express) or [your own server](./ssr-your-server) |
| A backend in another language                   | It asks a Mariner server: [From Your Backend](./backends), with a package for eight of them                                                |
| Anywhere, and the HTML can be the same for all  | No server: [the build writes it](./prerendering), and your page includes the file                                                          |
| Any site, with as little work in it as possible | [Mariner stands in front of it](./proxy) and renders the islands of the pages that pass                                                    |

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

## Limits

- **An app inside another app** starts in the browser: the server sends its fallback ([Islands inside an app](./ssr-apps#islands-inside-an-app-are-client-only)).
- **Routers**: Helm's route tables, vue-router, React Router, and TanStack Router for React render on the server. An app on another router starts in the browser.
- **The status is your server's**: an app that shows "not found" does not make the page a `404`, and an app's redirect is the page's only [when you ask for it](./ssr-state-and-routes#an-island-s-redirect).
- **On the Nitro module**, the apps' server code is part of the server build, so a new release of an app needs a new build of the server ([Nitro](./nitro#server-rendering)).
