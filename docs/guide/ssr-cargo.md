# Cargo From the Backend

[Cargo](./cargo) is the data an app needs wherever it is shown. Usually the app fetches it itself, in its `cargo.ts`. But your backend often has it already: the signed-in visitor, their orders, the product the page is about. Then give it to the app instead of fetching it twice.

<Diagram label="Your backend has the visitor’s orders and gives them to Mariner with the page. Mariner renders the orders app with them, and the page carries both the HTML and the data to the browser.">
  <Flow>
    <Box title="Your backend" note="has the data" />
    <Arrow label="gives it" />
    <Box kind="mariner" title="Mariner" note="renders with it" />
    <Arrow label="HTML + data" />
    <PageSketch header="none" catalog="none" orders="html" />
  </Flow>
</Diagram>

Each way of rendering has a place for it:

::: code-group

```php [Laravel]
// In the controller
Mariner::cargo('orders', ['customer' => auth()->user()->name, 'open' => 2]);
```

```erb [Rails]
<%= mariner_cargo "orders", @orders_cargo %>
```

```jinja [Python]
{{ mariner_cargo('orders', orders_cargo) }}
```

```html [Spring Boot]
<th:block th:utext="${#mariner.cargo('orders', ordersCargo)}"></th:block>
```

```cshtml [ASP.NET Core]
<mariner-cargo app="orders" data="Model.OrdersCargo" />
```

```html [Go]
{{ marinerCargo "orders" .OrdersCargo }}
```

```heex [Phoenix]
<.mariner_cargo app="orders" data={@orders_cargo} />
```

```jinja [Axum]
{{ mariner_cargo("orders", orders_cargo) }}
```

```jsx [Next.js]
<MarinerIsland name="orders" cargo={{ customer: user.name, open: 2 }} fallback="Loading…" />
```

```vue-html [Nuxt]
<MarinerIsland name="orders" :cargo="{ customer: user.name, open: 2 }" fallback="Loading…" />
```

```ejs [Express]
<%- mariner.cargo('orders', { customer: user.name, open: 2 }) %>
```

:::

The app reads it as it reads any cargo, with `useCargo()`, on the server and in the browser:

```ts
const orders = useCargo<{ customer: string; open: number }>()
```

With a [CSP nonce](./csp) on your page, give the helper the same one: each package's guide shows how.

::: warning Experimental
Server rendering is experimental: what is here may change in a minor release.
:::

## Which Apps Take It

An app takes its data from the page view when its [cargo mode](./cargo#cargo-modes) says so:

| Mode                 | Given a value                                              | Given none                          |
| -------------------- | ---------------------------------------------------------- | ----------------------------------- |
| `page`               | Renders with it                                            | `null`                              |
| `runtime`, `inline`  | Renders with it, and its own `cargo.ts` does not run       | Its `cargo.ts` runs, as before      |
| `build`, or no cargo | [Refused](#a-refused-value): the app starts in the browser | Its built data (`build`), or `null` |

So an app in mode `build`, the default, needs another mode first. Choose `page` when the data always comes from your backend.

## Cargo Mode `page`

An app whose data always comes from the page needs no `cargo.ts`:

```ts
// orders/mariner.config.ts
export default defineMarinerConfig({
  mariner: 'orders',
  ssr: true,
  cargo: { mode: 'page' },
})
```

Its `useCargo()` is the value your backend gave, else `null`. `sail build --cargo page` does the same for the apps whose config sets no mode.

A `cargo.ts` next to a `page` app is **sample data for `sail dev`**. Dev runs it for a page that has no data for the app, such as a preview page, so the app shows something while you work on it. Builds ignore it.

## In the Page, in the Clear

The value is in the page's head, as JSON:

```html
<script type="application/json" data-mariner="cargo" data-app="orders">
  { "customer": "Ada", "open": 2 }
</script>
```

::: warning
Anyone who loads the page can read it, and so can every script on the page. Give an app what its browser code may see: never a secret, a token or another visitor's data.
:::

The page is this visitor's now, so it is sent as `no-store`. If your backend caches such pages itself, the cache key must hold what the data depends on.

## In a Call of Your Own

Calling [the render service](./render-service) or [`createMarinerRenderer`](./ssr-your-server) yourself, the data is the field `cargo`: one JSON value per app, for the whole page view.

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

In process it is the same input: `renderer.renderIslands({ islands, cargo: { account: user } })`. The answer's `head` brings the script for the browser.

## Advanced

### Which Value Wins

An app renders with the first of these:

1. the call's value
2. the one the `context` carries: an earlier call of the page view gave it, or ran it
3. a run of its cargo, or `null` for a `page` app

An app given a value runs no cargo, and `onCargoRun` is not called for it. The value is what its `useCargo()` returns on the server and, from the embedded script, in the browser. It is embedded in the head and carried in the `context`, and the answer is `no-store`. A `page` app given nothing embeds nothing, and makes the page no less cacheable.

### One Value per Page View

The browser reads the first script for the app, once, when the app's code loads: one script per app, in the head, before the islands.

So give an app the same value in every call of a page view. Its head part, and its cargo script, comes once, with the first call that has it. A later call's other value would render HTML the browser hydrates with the first value.

### A Refused Value

An app in mode `build` has its data in its code, so it cannot take another. Its islands come back with `error`, no `html`, `src` still pinned and nothing embedded. They mount in the browser with the data the app was built with, and the other apps render. The `error` says:

- `{app} cannot take the call's cargo: its cargo is built into its code (cargo mode build); a call's cargo needs cargo mode page, runtime or inline`
- `… it has no cargo; …`, for an app without any

A key for an app the call has no island of, or one the service cannot render (unknown, no `ssr`), is ignored: neither carried nor embedded.

### What a Value May Be

The input is checked, and a bad one is a `TypeError` in process and a `400` over HTTP:

- `cargo` is a plain object, its keys apps' names (no space, `/`, `?` or `#`).
- Its values are JSON that comes back as it was. A function, a symbol, `NaN` or `Infinity`, a `Date`, a `Map` or another class's instance, and a cycle are refused: `cargo.account: JSON only (plan.since is not)`.
- `undefined` is no value: the app falls back to the context or a run. `null` is a value.

### What a `page` App's Build Has

The build bakes no data and writes no `cargo.mjs`. `cargo-data.js` is a `404`, and the manifest says `cargo: 'page'`. The browser code reads the page's script, else `null`, and never imports anything for it.

`sail build` lists those apps (`cargo from the page: account (…)`), and `sail doctor` lists a build's and notes the samples. `sail serve --preview` gives them `null`, and its panel says the cargo comes from the page.

### Client-Only Islands and the Embedded Script

A `page` app reads the script whether or not it is server-rendered. An island the service does not render gets its cargo from the same script: one without `ssr`, one on a page whose backend calls no render service, or one whose call failed. When no answer's head brought the script, the backend writes it itself. `embeddedCargo(app, data, nonce?)` from [`mariner-fe/server`](/api/server/rendering#embeddedcargo) writes it as the service does: the JSON's `<`, U+2028 and U+2029 escaped, so it never ends the script, the app's name escaped, and the CSP nonce on it.

An `ssr` app with `runtime` or `inline` cargo reads it first too, before its mode's delivery. An app without `ssr` in those modes never reads it.

A page that has the script already (the backend wrote it before calling) sends the app in the call's `embedded` (`"embedded": ["account"]`, with its value in `cargo`). The head part then leaves the app's cargo script out, so the page keeps one. [Mariner in front of the site](./proxy) does this with the scripts it finds in the page.

### Where Else It Holds

`sail dev`'s endpoint and the streamed calls (NDJSON) follow the same rules. The [early head](./ssr-streaming#the-early-head) (the start line) is unchanged, as it runs no cargo. The [Laravel package](./laravel#cargo-from-the-backend) sends the data with `Mariner::cargo()` and writes the scripts no answer brought.
