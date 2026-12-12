# Cargo From the Backend

::: warning Experimental
Server rendering is experimental: what is here may change in a minor release.
:::

This works in every [setup](./server-rendering#pick-a-setup), as a field of the render call, a helper of the packages, or a script in the page.

The backend often has an app's data already: the signed-in visitor, their cart, the product the page is about. Instead of a `cargo.ts` that fetches it again, give it in the render call: `cargo`, one JSON value per app for the page view (experimental, as all of server rendering).

```json
{
  "islands": [
    { "app": "account", "id": "account-1" },
    { "app": "catalog", "id": "catalog-1", "props": { "category": "compasses" } }
  ],
  "cargo": { "account": { "name": "Ada", "plan": "pro" } },
  "request": { "url": "https://www.example.com/shop" }
}
```

In process it is the same input: `renderer.renderIslands({ islands, cargo: { account: user } })`.

**Which value an app renders with**: the call's, else the one the `context` carries (an earlier call of the page view gave it, or ran it), else a run of its cargo. An app given a value runs no cargo (`onCargoRun` is not called for it), and the value is what its `useCargo()` returns on the server and, from the embedded script, in the browser.

**By the app's [cargo mode](./cargo#cargo-modes)**:

| Mode                 | Given a value                                                                                  | Given none                                         |
| -------------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `runtime`, `inline`  | Rendered with it in place of a run; embedded in the head, carried in the `context`; `no-store` | Its cargo runs, as before                          |
| `page`               | Rendered with it; embedded, carried; `no-store`                                                | The context's value, else `null`; nothing embedded |
| `build`, or no cargo | Refused: its islands fail (below), the other apps render                                       | Its built data (`build`), or `null`                |

A refused app's islands come back with `error` (`{app} cannot take the call's cargo: its cargo is built into its code (cargo mode build); a call's cargo needs cargo mode page, runtime or inline`, or `… it has no cargo; …`), no `html`, `src` still pinned and nothing embedded for it: they mount in the browser with the data the app was built with. A key for an app the call has no island of, or one the service cannot render (unknown, no `ssr`), is ignored: neither carried nor embedded.

**The input is checked** (a `TypeError` in process, `400` over HTTP): `cargo` is a plain object, its keys apps' names (no space, `/`, `?` or `#`), its values JSON that comes back as it was: a function, a symbol, `NaN` or `Infinity`, a `Date`, a `Map` or another class's instance, a cycle are refused (`cargo.account: JSON only (plan.since is not)`). `undefined` is no value (the app falls back to the context or a run); `null` is a value.

## Cargo mode `page`

An app whose data always comes from the page sets `cargo: { mode: 'page' }` in its `mariner.config` (or is built with `--cargo page`) and needs no `cargo.ts`. The build bakes no data and writes no `cargo.mjs` (`cargo-data.js` is a `404`; the manifest says `cargo: 'page'`); its `useCargo()` is, on the server, the page view's value (the call's, else the context's, else `null`), and in the browser the page's embedded script, else `null`, never an import. `sail build` lists those apps (`cargo from the page: account (…)`), and `sail serve --preview` gives them `null` (its panel says the cargo comes from the page).

A `cargo.ts` next to a `page` app is **sample data for `sail dev`**: dev runs it for a page that embeds no cargo (the preview pages, a host page without the script), so the app shows something while you work on it. Builds ignore it. `sail doctor` lists the `page` apps of a build and notes the samples.

## In the page, in the clear

The value is embedded in the page's head as JSON (`<script type="application/json" data-mariner="cargo" data-app="account">`): anyone who loads the page can read it, and so can every script on the page. Give an app what its browser code may see, never a secret, a token or another visitor's data.

The browser reads the first such script for the app, once, when the app's code loads: one script per app, in the head, before the islands. Give an app the same value in every call of a page view: its head part (and its cargo script) comes once, with the first call that has it, so a later call's other value would render HTML the browser hydrates with the first value.

## Client-only islands and the embedded script

A `page` app reads the script whether or not it is server-rendered: an island the service does not render (no `ssr`, a page whose backend calls no render service, a failed call) gets its cargo from the same script, which the backend writes itself when no answer's head brought it: `embeddedCargo(app, data, nonce?)` from [`mariner-fe/server`](/api/server#embeddedcargo) writes it as the service does (the JSON's `<`, U+2028 and U+2029 escaped, so it never ends the script; the app's name escaped; the CSP nonce). An `ssr` app with `runtime` or `inline` cargo reads it first too, before its mode's delivery; an app without `ssr` in those modes never reads it.

A page that has the script already (the backend wrote it before calling) sends the app in the call's `embedded` (`"embedded": ["account"]`, with its value in `cargo`): the head part then leaves the app's cargo script out, so the page keeps one. [Mariner in front of the site](./proxy) does this with the scripts it finds in the page.

## Cache

A call that gives an app a value answers `no-store`, as per-request cargo does: the page is the visitor's. A `page` app given nothing makes the page no less cacheable. If your backend caches pages it gives cargo to, the cache key must hold what the cargo depends on, as for any page that embeds a visitor's data.

`sail dev`'s endpoint and the streamed calls (NDJSON) follow the same rules; the early head (the start line) is unchanged, as it runs no cargo. The [Laravel package](./laravel#cargo-from-the-backend) sends it with `Mariner::cargo()` and writes the scripts no answer brought.
