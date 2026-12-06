# Roadmap

Work planned after 3.0. Directions A (import maps) and B (shared dependencies) shipped in 3.0: see the [CHANGELOG](CHANGELOG.md). Everything below is open, roughly in the order it should be done.

Two principles from A + B carry forward: import maps stay **optional** (built apps always work by plain URL), and **bundling stays the default** for dependencies.

## Open question: 3.0 or 4.0

Direction C changes how `mount` works, which breaks every host page. Decide whether it goes into 3.0 before release (3.0 already breaks: Node, Vite peer, the `sail` binary, the pointer output) or waits for 4.0.

## A + B follow-ups

- **Rollback, canary and preview from `sail serve`.** The output already allows them by hand: swap `importmap.json` or a pointer. Missing: a registry of builds ("app1 → this manifest", in storage or a `sail serve` endpoint), a different map or pointer for a share of requests (canary), and an override such as `?mariner=app1@pr-123` or a cookie to test one PR build against production apps.
- **Import map in dev.** `sail dev` shares dependencies by URL but serves no map, so host pages can only use `navigator:app1` names with a built map. Serve `/importmap.js` in dev mapping `navigator:<app>` to `/{app}/navigator.js`, so the same host page code works in dev and production. Host pages in dev are often on another origin: build absolute URLs from the script's own `src`.
- **Hide the pointer request.** Without the map, each navigator costs one extra small request (pointer → hashed module). Options: `modulepreload` hints a host page or backend helper can emit from `mariner-manifest.json`.
- **Older browsers.** Document (and test) es-module-shims for browsers without import maps or import-map `integrity`.
- **Safari and integrity.** WebKit bug 326340: an `Integrity-Policy` header combined with an import map blocks modules. Recheck before recommending integrity to Safari users.

## C. Navigator contract v2 and islands

- `mount(target: string | Element, props)`, `update(props)`, `unmount()`. Today Vue's `mount` takes a selector (`'#app1'`) and React's an element id (`'app3'`), and there are no props.
- Typed `defineNavigator<Props>()` (it is typed `any` today), with props carried into the generated `.mariner/mariner.d.ts`.
- New adapters: Svelte, Solid, Preact, Lit.
- `<mariner-island name="app1" props="…" loading="visible">`: a custom element so any backend template (Twig, Blade, Razor, Django) mounts an app with one tag. This makes "backend template integration" a real feature.

## D. Developer experience

- A dev client script served by `sail dev` that sets up host pages (the React refresh preamble, the dev import map), so nothing is copy-pasted into them.
- Re-run type generation for an app when its navigator changes during `sail dev` (a watcher, not a redesign). In 3.0, <kbd>t</kbd> in `sail dev` regenerates `.mariner/mariner.d.ts` for the TypeScript apps it runs, on demand, and `sail doctor` says when it is older than a navigator; what remains is doing it on its own, for the app that changed.
- A small overlay listing loaded navigators, their versions and cargo data.

Done in 3.0: `sail create` scaffolds a new app (Vue, React or plain JavaScript, in TypeScript or JavaScript, joining a fleet), and `sail doctor` checks a workspace.

## E. Production hardening

- A failing navigator renders a fallback instead of breaking the page.
- Performance marks per navigator.
- CSP nonce support.
- `sail check`: compare what consumers import against the deployed manifests (`exports` in `mariner-manifest.json`), to catch breaking export changes before deploying.

Done in 3.0: `immutable` cache headers for content-hashed files in `sail serve`.

## F. Server rendering and edge

- Each adapter server-renders its navigator; islands hydrate on the client.
- Rewrite the serve handler from `node:http` to the standard `(Request) => Response` shape, so serve mode and cargo run on Workers, Deno and Bun too.
