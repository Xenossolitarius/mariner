# Navigator

The navigator contract (v2), the framework adapters, and the helpers every navigator uses.

## Concept

A "navigator" is the public interface of a microfrontend: the object its `navigator.ts/js` exports as `navigator`. Host pages and `<mariner-island>` (`src/island/`) mount it; other apps import its other exports (`navigator:<app>`).

## Contract v2 (`types.ts`, `target.ts`)

- `Navigator<Props>` — `{ mount(target: string | Element, props?: Props): MountedNavigator<Props> }`. Each `mount` renders one instance of the app; a page may mount a navigator several times, each instance with its own state
- `MountedNavigator<Props>` — `{ update(props), unmount(), ready? }`: `update` replaces the props as a whole (a key left out is gone) and keeps the instance's state (never remounts); `unmount` is idempotent, `update` after it does nothing. `ready` (optional): for a navigator whose first render is on the page only after `mount()` returned (React), resolves then (or when unmounted first), rejects with the error when it failed; `<mariner-island>` waits for it before `mariner-island:mount` (and `mountIsland`'s `ready`). Vue and most hand-written navigators render within `mount()` and leave it out
- `MarinerPage` — `window.__MARINER__`: `{ releases?, cargo?, island?, nonce?, lighthouse? }`, the release each app runs as the page's `importmap.js` noted it (a build's live ids, `sail serve`'s choice, an override), each app's cargo mode (a build's maps; `<mariner-island>` preloads a `runtime` app's `cargo-data.js`), the island runtime the map's dir serves (`MarinerIslandRuntime`: `{ url, integrity?, version }`, a build's hashed copy, `sail dev`'s readable one) and the page's CSP nonce (set by the page, never by Mariner: read after the meta tag); `lighthouse: { record? }` (`record: true`: Lighthouse's inspector logs from the page's start, read when its runtime is created). `NavigatorErrorDetail.release?`
- `NavigatorErrorDetail` — `MountErrorDetail` (an adapter's: `{ app, instance, phase: MountErrorPhase, error, info?, release? }`, `MountErrorPhase` `mount | render | update | unmount`) or `LighthouseErrorDetail` (`{ app: string | null, phase: 'lighthouse', error, info: LighthouseErrorInfo, key?, event?, release? }`, dispatched on `document` by `src/lighthouse/`; `LighthouseErrorInfo` `effect | subscriber | computed | listener | owner | persist | sync | inspect`). `NavigatorErrorPhase` is `MountErrorPhase | 'lighthouse'`. `<mariner-island>` relays only its app's mount errors (it skips `phase: 'lighthouse'`)
- `NavigatorProps<N>` (props of a navigator type), `AnyProps` (`Record<string, unknown>`, the default)
- `resolveTarget(target)` — a string is always a CSS selector (`querySelector`), an element is used as it is; nothing matched throws `mariner: no element matches the mount target "…"`. The adapters and hand-written navigators use it

## Entries

- `index.ts` (`mariner-fe/navigator`) — the types, `resolveTarget`, `defineNavigator`, `useCargo`. Imports no framework (`package-build.integration.test.ts` checks it)
- `vue.ts` (`mariner-fe/navigator/vue`) — `createVueNavigator<Props = never, C>(component, { setup?, name? })`: per mount `createApp({ render: () => h(component, state) })` with `state` a `shallowReactive` copy of the props (`update` deletes the keys left out and assigns the rest, so the component re-renders with its state); `setup(app)` runs on each app before it mounts (`app.use(pinia)`); before it, `app.provide(Symbol.for('mariner.app'), knownAppName(…))` names the app for `mariner-fe/lighthouse/vue` (null without `name` or island: the page) (an `inject`, no import of Lighthouse). Props: the explicit generic, else `VueComponentProps<C>` (`$props` minus Vue's `VNodeProps`/`AllowedComponentProps`/`ComponentCustomProps`, a functional component's first parameter; `any`/`unknown` `$props`, as under a `*.vue` shim, and an `any` component → `AnyProps`; in `.mariner/mariner.d.ts` a `.vue` component is Vue's own declaration, so `createVueNavigator(App)` there has `App.vue`'s `defineProps`). TypeScript has no partial inference, hence the `never` marker (`PropsOf`). Errors: it wraps `app.config.errorHandler` (after `setup`, calling the one `setup` set, else `console.error('[mariner] app: info')`); during the mount the first error (or a throw of `createApp`/`setup`/`mount`) fails it: unmount, `element.replaceChildren(...fallback)` (the target's child nodes before `mount`), `mariner:error` phase `mount`, and the handle does nothing. Later errors are phase `render` and the app keeps running. `update` measures once per tick (`nextTick`)
- `react.ts` (`mariner-fe/navigator/react`) — `createReactNavigator<Props>(component, { root?, name? })`: per mount `createRoot(resolveTarget(target), root)`, `render(createElement(AppContext.Provider, { value: knownAppName(…) }, createElement(Boundary, …, createElement(component, { ...props }))))` (`AppContext` from `react-app.ts`: the app's name for `mariner-fe/lighthouse/react`); `update` renders again. `Boundary` (a class error boundary): `componentDidMount` → mount measured (until commit), `componentDidUpdate` → update measured, `componentDidCatch` → phase `mount` before the first commit, `render` after: the root is unmounted in a microtask and the target's original children are put back. React renders after `mount()` returns, so its `mariner:error` comes later; the handle's `ready` settles at the first commit (`componentDidMount`) or rejects with the first render's error (caught so an unawaited `ready` never warns), so an island dispatches `mariner-island:mount` only after the commit and a failed first render is only an error. No `flushSync`: `mount()` may run inside another React render or commit. Props inferred from `JSXElementConstructor<Props>` (default `Record<string, never>`). `<StrictMode>`/providers: wrap the component (playground app3's `main-navigator.tsx`)
- `instrument.ts` — what both adapters share: `appName(name, element)` (the option, else the closest `<mariner-island>`'s `name`, else `navigator`: errors and measures), `knownAppName(name, element)` (the same without the `navigator` placeholder: null; what the adapters give Lighthouse's bindings, so a nameless mount is the page, unattributed), `nextInstance(app)` (a page-wide counter per app: 1, 2, …), `reportError(element, detail)` (a bubbling `mariner:error` CustomEvent, `MountErrorDetail` `{ app, instance, phase, error, info? }`, phases `MountErrorPhase` `mount | render | update | unmount`, typed in `GlobalEventHandlersEventMap` by `types.ts`), `measure(app, phase, start, instance, element)` (`performance.measure('mariner:{app}:{phase}', { start, detail: { app, instance, id?, release? } })`: `id` the target element's when it has one (an island's: the preview panel's times), never throws), `releaseOf(app)` (`window.__MARINER__.releases[app]`: in the error detail and the measures when known). `mount()` throws only from `resolveTarget`. The island runtime has its own copy of the measure (it imports nothing) and measures `mariner:{app}:import` (detail `{ app, src, id?, release? }`; the island events' detail has `release` too)
- `react-app.ts` — `AppContext` (`createContext<string | null>(null)`): `react.ts` provides the app's name with it, `src/lighthouse/react.ts` reads it. Both import it, so the library build makes it a chunk of its own (`_chunks/library/react-app.mjs`), one context for both. Not on `globalThis`: a context belongs to one copy of React. Neither adapter imports Lighthouse
- The adapters re-export the contract's types, so a navigator's generated declarations can name them through the module it imports. vue, react and react-dom are optional peers: an app resolves only its own framework

## Navigator Config (`config.ts`)

- `defineNavigator` — overloads: `defineNavigator(navigator)` returns the object's own type (members beyond `mount` kept), `defineNavigator<Props>(navigator)` returns `Navigator<Props>`. `mount` must return `{ update, unmount }` (a v1 navigator is a type error; `<mariner-island>` still mounts one at runtime, with a warning)

## Cargo (Server-Side Data Injection)

- `useCargo<T>()` — Returns server-side data from the app's `cargo.ts` file. Works in any file within the project (navigator.ts, Vue components, nested modules). Module-level: every mount of an app sees the same data
- At dev/build time, the `resolve-cargo` Vite plugin replaces `useCargo()` with an import from `virtual:mariner-cargo` (it finds the `useCargo()` call, whatever imports it). Dev: the data, the cargo run on every page load. A build, by the app's cargo mode (`config/cargo.ts`: its `cargo.mode`, else `sail build --cargo`, else `build`): `build` → the data, run once, in the code; `runtime` → the default export of `/{rootBase}/{app}/cargo-data.js`, which the serve server answers per request; `inline` → `export default __MARINER_CARGO__`, the constant on the first line of `navigator.js` (`null` as built) that the serve server fills in per request
- The cargo function takes no arguments (it never sees the request): per-visitor data comes from the host page as island props
- Each app has an optional `cargo.ts` in its root that exports `cargo = async () => ({ ... })`. This function can fetch from APIs, read databases, return env vars, etc.

## Types in `.mariner/mariner.d.ts`

`sail generate` (and `sail dev` as a TypeScript app's navigator or the scripts and `.vue` components it imports change) bundles each TypeScript navigator's declarations, so a typed navigator is `Navigator<App1Props>` there, and adds a global `MarinerIslands` map (app → `NavigatorProps<typeof import('navigator:app')['navigator']>`) that types `<mariner-island>` props. A navigator made from a `.vue` component gets its props from the component (`defineProps`): type generation reads `.vue` files with Golar, vue-tsc, TypeScript 7.1's content mappers or `@vue/compiler-sfc` (`server/generate-types/vue-declarations.ts`), so no explicit generic is needed. `sail build --types` writes the same declarations next to each built app for `sail check --types`, which compares each imported name's type (and a navigator's props) with what the importer was built against.

## Virtual Module Pattern

Apps import navigators from other apps via `navigator:<appname>`:

```ts
import { pinia } from 'navigator:shared'
```

These are resolved by the `resolve-virtual-navigators` Vite plugin at dev/build time.

- Dev: marked as external, served at `/{appname}/navigator.js`
- Build: rewritten to `/appname/navigator.js`, marked as external in bundle
