# Islands

An **island** is a tag that puts an app on a page. You add one script once, then a `<mariner-island>` wherever an app goes. It works in any HTML: a static file, a CMS block, a template of your backend.

<PageViews show="browser" />

```html
<script type="module" src="https://mfe.example.com/mariner-island.js"></script>

<mariner-island name="catalog" props='{"category":"maps"}'>
  <p>Loading…</p>
</mariner-island>
```

- `name` says which app. Its code loads from next to the script, here `https://mfe.example.com/catalog/navigator.js`.
- `props` is what the app gets to know, as JSON.
- What is inside the tag shows until the app runs, and again if it fails.

Remove the tag and the app goes with it. Change `props` and the app follows, keeping its state.

<LiveDemo title="Five islands, and one that waits">

Scroll down in the demo: the card under "Below deck" is an island that loads only when you reach it. Break it, and the rest of the shop keeps working.

</LiveDemo>

## Props

Write props in the tag as JSON, or set them from a script as any object:

```html
<mariner-island id="cart" name="cart" props='{"currency":"EUR"}'></mariner-island>

<script type="module">
  const island = document.querySelector('#cart')
  island.props = { currency: 'EUR', onCheckout: () => location.assign('/checkout') }
</script>
```

Set either one again and the app gets the new props as a whole, with its state kept. Assign a new object: changing a key of the old one does not reach the app.

### From a Server Template

Your server knows the product, the user and the language, so its template writes them. The one rule is to escape the JSON for an attribute, which each engine does in its own way:

::: code-group

```blade [Laravel]
<mariner-island name="app1" props="{{ json_encode($props) }}"></mariner-island>
```

```erb [Rails]
<mariner-island name="app1" props="<%= props.to_json %>"></mariner-island>
```

```jinja [Django]
{# the view: context["props_json"] = json.dumps(props) #}
<mariner-island name="app1" props="{{ props_json }}"></mariner-island>
```

```jinja [Jinja, Flask]
<mariner-island name="app1" props='{{ props|tojson }}'></mariner-island>
```

```twig [Symfony]
<mariner-island name="app1" props="{{ props|json_encode|e('html') }}"></mariner-island>
```

```razor [ASP.NET Core]
@using System.Text.Json

<mariner-island name="app1" props="@JsonSerializer.Serialize(Model.Props)"></mariner-island>
```

:::

The [backend packages](./backends) write the tag for you. Why each of these is safe, and how to write the props into a script instead: [Escaping in Each Template Engine](#escaping-in-each-template-engine).

::: warning Props are in the page source
Every visitor can read them, and so can every cache in between. Never put secrets, server tokens or another user's data in props. The same holds for [cargo](./cargo#cargo-or-props), which is a module any visitor can fetch.
:::

Props are what your page knows about this place on it: which product, which language. What the app needs on every page belongs in its own [cargo](./cargo#cargo-or-props).

## All Attributes

| Attribute    | Meaning                                                                                                                                                      |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `name`       | The app: its navigator is `{base}/{name}/navigator.js`, `base` being the directory of the runtime's URL                                                      |
| `src`        | A navigator URL instead of `name` (resolved against the page), for a navigator served elsewhere. When both are given, `src` is the one loaded                |
| `props`      | The app's props as a JSON object. Missing or blank: `{}` (or the script `props-from` names, or the island's JSON script child: see [Props](#props))          |
| `props-from` | The `id` of a `<script type="application/json">` elsewhere on the page holding the props: see [From a Script Elsewhere](#from-a-script-elsewhere-props-from) |
| `loading`    | When the app loads: `eager` (the default), `visible` or `idle`. See [Loading](#loading)                                                                      |
| `timeout`    | Gives up on a navigator module that has not loaded after so many milliseconds (`timeout="8000"`): an `import` error, the fallback stays                      |
| `ssr`        | The children are the app's HTML from the server: the island hydrates them (experimental). See [Server-Rendered HTML](#server-rendered-html-ssr)              |

How `name` resolves:

| Runtime                                         | `<mariner-island name="app1">` loads            |
| ----------------------------------------------- | ----------------------------------------------- |
| `http://localhost:3000/mariner-island.js`       | `http://localhost:3000/app1/navigator.js`       |
| `https://cdn.example.com/mfe/mariner-island.js` | `https://cdn.example.com/mfe/app1/navigator.js` |

So a build with `--rootBase mfe` serves the runtime at `/mfe/mariner-island.js`, and its islands find the apps under `/mfe/`.

## Loading

| `loading`         | The app loads                                                                                         |
| ----------------- | ----------------------------------------------------------------------------------------------------- |
| `eager` (default) | At once                                                                                               |
| `visible`         | Once the island scrolls into view (an `IntersectionObserver`; at once where there is none)            |
| `idle`            | When the page is idle (`requestIdleCallback`, at most 2 s later; a short timeout where there is none) |

`loading` is read when the island starts loading. With `visible`, the island needs a box of its own for the observer to see: do not style it `display: contents`.

When the runtime is defined while the page is still being parsed, an island waits for `DOMContentLoaded` before it starts, so its fallback children are all there. On a [streamed page](#streamed-results-stream), a result arriving after an island starts it at once: its children are complete.

## Fallback

The island's children are its fallback: server-rendered content, a skeleton, a "Loading…" line. They show until the app mounts into the island and replaces them. When anything fails, they stay (after a failed `mount`, they are put back), so a page without the app still shows something useful. An island with no children is fine too.

That holds for the app's own failures too. An app made with the [adapters](./navigators#errors-and-fallbacks) whose first render (or `setup`) throws is unmounted and the island's children are put back, and so is a React app whose render throws later: the rest of the page goes on.

With [`ssr`](#server-rendered-html-ssr), the children are the app's own HTML, which the island hydrates instead of replacing; a copy of it is the fallback.

## Updates, Remounts and Removal

| What happens                            | The island                                                                                                                       |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `props` changes (attribute or property) | Calls the app's `update`: same instance, state kept                                                                              |
| `name` or `src` changes                 | Unmounts the app, shows the fallback again and mounts the other app                                                              |
| The element is removed                  | Unmounts the app. The unmount waits a microtask: moving the element within one task, or with `moveBefore()`, does not remount it |
| A removed element is put back later     | Mounts a fresh instance; the fallback shows again meanwhile                                                                      |

```js
const island = document.querySelector('mariner-island[name="app1"]')

island.setAttribute('props', JSON.stringify({ title: 'Renamed' })) // update, state kept
document.querySelector('#sidebar').append(island) // a move: nothing remounts
island.remove() // unmounts app1
```

## Events and Errors

Every island says when its app is on the page, and when it failed. Both events bubble, so one listener on `document` hears them all:

```js
document.addEventListener('mariner-island:mount', (event) => console.log('mounted', event.detail.name))
document.addEventListener('mariner-island:error', (event) => console.error('island failed', event.detail))
```

| Event                  | `detail`                                       | When                                                            |
| ---------------------- | ---------------------------------------------- | --------------------------------------------------------------- |
| `mariner-island:mount` | `{ name, src, release?, hydrated? }`           | The app's first render is on the page (each time it mounts one) |
| `mariner-island:error` | `{ name, src, phase, error, info?, release? }` | Anything failed                                                 |

On an error the fallback stays, and the console says what failed: `[mariner-island] app1: import failed` with the error. `phase` says which step it was: [What an Island Error Says](#what-an-island-error-says).

## Islands Inside an App

An app can show another app: it renders a `<mariner-island>` among its own elements, and the island runtime mounts the other app there. A product page shows the cart, a dashboard shows a chart from another team. Such an island is client-only: the server sends its fallback ([below](#on-the-server)).

Use `MarinerIsland` for it, the component below, not the tag itself. A framework that thinks it rendered what is inside the tag puts it back over the other app ([why](#why-not-the-tag-in-a-template)).

### `MarinerIsland`

Each framework's adapter has the component:

::: code-group

```vue [Vue]
<script setup lang="ts">
import { MarinerIsland } from 'mariner-fe/navigator/vue'

const props = defineProps<{ currency: string }>()
</script>

<template>
  <aside class="sidebar">
    <MarinerIsland name="cart" :props="{ currency: props.currency }" fallback="Loading the cart…" />
  </aside>
</template>
```

```tsx [React]
import { MarinerIsland } from 'mariner-fe/navigator/react'

export const Sidebar = ({ currency }: { currency: string }) => (
  <aside className="sidebar">
    <MarinerIsland name="cart" props={{ currency }} fallback="Loading the cart…" />
  </aside>
)
```

```tsx [Preact]
import { MarinerIsland } from 'mariner-fe/navigator/preact'

export const Sidebar = ({ currency }: { currency: string }) => (
  <aside class="sidebar">
    <MarinerIsland name="cart" props={{ currency }} fallback="Loading the cart…" />
  </aside>
)
```

```svelte [Svelte]
<script lang="ts">
  import { MarinerIsland } from 'mariner-fe/navigator/svelte'

  let { currency }: { currency: string } = $props()
</script>

<aside class="sidebar">
  <MarinerIsland name="cart" props={{ currency }} fallback="Loading the cart…" />
</aside>
```

```tsx [Solid]
import { MarinerIsland } from 'mariner-fe/navigator/solid'

export const Sidebar = (props: { currency: string }) => (
  <aside class="sidebar">
    <MarinerIsland name="cart" props={{ currency: props.currency }} fallback="Loading the cart…" />
  </aside>
)
```

```ts [Lit]
import { html } from 'lit'
import { MarinerIsland } from 'mariner-fe/navigator/lit'

// In the element's render(): a directive, not an element
render() {
  return html`<aside class="sidebar">
    ${MarinerIsland({ name: 'cart', props: { currency: this.currency }, fallback: 'Loading the cart…' })}
  </aside>`
}
```

:::

| Prop       | Meaning                                                                                                |
| ---------- | ------------------------------------------------------------------------------------------------------ |
| `name`     | The app, as the attribute                                                                              |
| `src`      | A navigator URL, as the attribute                                                                      |
| `props`    | The app's props, written on the island as JSON. New props call the app's `update`: its state is kept   |
| `loading`  | `eager`, `visible` or `idle`, as the attribute                                                         |
| `timeout`  | Milliseconds, as the attribute                                                                         |
| `id`       | The island's `id`: its [measures](#performance), the app's [ids](../api/navigator#ids)                 |
| `fallback` | Text shown until the app mounts and after it fails (escaped). Read once: a later value changes nothing |

What happens to the app inside:

| The holder                                                   | The app inside                                                 |
| ------------------------------------------------------------ | -------------------------------------------------------------- |
| Renders again for its own state                              | Nothing: same island, same instance, same DOM                  |
| Renders other `props`                                        | `update` with them: same instance, state kept                  |
| Renders another `name` or `src`                              | Unmounted; the other app mounts (the fallback shows meanwhile) |
| Removes the component (`v-if`, a condition, its own unmount) | Unmounted with its island                                      |

In plain JavaScript, [`islandHtml`](#plain-javascript-islandhtml) writes the same island as an HTML string.

### On the Server

The server renders the holder with the island and its fallback in it, never the app inside, even when that app is built with `ssr: true`. In the browser the island starts as any island without `ssr`: it loads the app's module, its CSS and its cargo (a `runtime` app's `cargo-data.js`), and mounts it over the fallback, while the holder hydrates around it. A fallback the size of the app keeps the page from moving.

The page needs the island runtime, as for any island: a holder that is an island has it; a holder mounted with `mount()` on a page without it needs `mariner-island.js` there too.

### Typed

`name` types `props` from [`MarinerIslands`](#typed-islands): `name="cart"` takes the cart's props, in JSX and in a Vue template a type checker reads (Golar, vue-tsc), and `islandHtml` the same. A name the map does not have takes any object.

## From JavaScript: `mountIsland`

`mountIsland(target, options)` mounts an app as an island would, from a script, and never throws: it puts a `<mariner-island>` into `target` (a selector or an element) and returns at once.

```ts
import { mountIsland } from 'mariner-fe/island'

const cart = mountIsland('#cart', {
  name: 'cart',
  props: { currency: 'EUR' },
  fallback: 'The cart is not available right now',
  timeout: 8000,
})

const result = await cart.ready
if (!result.mounted) console.warn(`cart failed (${result.phase})`, result.error)

cart.update({ currency: 'USD' })
cart.unmount() // removes the island, puts back what #cart held
```

| Option     | Meaning                                                                                                                                                                                                              |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`     | The app, as the attribute                                                                                                                                                                                            |
| `src`      | A navigator URL, as the attribute                                                                                                                                                                                    |
| `props`    | The props (any object: they go to the `props` property)                                                                                                                                                              |
| `fallback` | Text or a node, shown until the app mounts and after it fails. Without it, what `target` holds                                                                                                                       |
| `loading`  | `eager`, `visible` or `idle`, as the attribute                                                                                                                                                                       |
| `timeout`  | Milliseconds, as the attribute                                                                                                                                                                                       |
| `ssr`      | `true`: `target` holds the app's server HTML for these props, which the island hydrates ([`ssr`](#server-rendered-html-ssr), experimental). Leave `fallback` out: `unmount` puts back a copy of that HTML as it came |

It returns `{ element, ready, update, unmount }`. `ready` settles with the island's first `mariner-island:mount` (`{ mounted: true }`) or `mariner-island:error` (`{ mounted: false, phase, error }`) and never rejects; a target that matches nothing gives `phase: 'target'` and `element: null`. For a React app too, `ready` waits for the first render: `{ mounted: true }` means it is on the page, and a first render that fails gives `{ mounted: false, phase: 'mount' }`. The events bubble from the island as for any other.

## While You Develop

Point the page at the dev server, and load its `importmap.js` first:

```html
<script src="http://localhost:3000/importmap.js"></script>
<script type="module" src="http://localhost:3000/mariner-island.js"></script>
```

A React app built with `@vitejs/plugin-react` does not start without it: it adds React Fast Refresh's preamble for every React app that runs. It also brings the [dev overlay](./dev-server#the-dev-overlay), which lists the page's islands. To see an app as an island without writing a page, open its [preview page](./preview): `http://localhost:3000/_preview/app1`.

## Advanced

### More Ways to Give Props

#### How Props Are Read

Where the props come from, first match wins:

1. The `props` attribute or property: they are one value, whichever was set last
2. The `<script type="application/json">` that [`props-from`](#from-a-script-elsewhere-props-from) names
3. A `<script type="application/json">` [child](#from-a-script-child) of the island
4. None: `{}`

The property takes values JSON cannot hold (functions, dates, class instances). It can be set before the element is defined, that is before the runtime has loaded: the island takes it when it starts.

A `props` attribute that is not a JSON object is an error (`props` phase): nothing mounts until the props are valid, and a mounted app keeps the props it has.

#### From a Script Elsewhere: `props-from`

`props-from` names a JSON script anywhere in the island's document by its `id`. Several islands can read one script, and they follow it: a change to its text updates every island that reads it.

```html
<script type="application/json" id="product">
  { "sku": "A-100", "currency": "EUR" }
</script>

<mariner-island name="gallery" props-from="product"></mariner-island>
<mariner-island name="buy-box" props-from="product"></mariner-island>
```

- **A bare id**, as `<label for>` and `aria-labelledby` take one, not a selector: `props-from="product"`, not `"#product"`. Ids are what a template already writes, an id names one element, and the lookup (`getElementById`) cannot match more than meant. An island in a shadow root looks in that shadow root.
- **The element must be a `<script type="application/json">`** (not one whose `data-mariner` names something else, such as `cargo`). An id that names nothing, or another element, is an error in the `props` phase: nothing mounts, the fallback stays.
- **When it is read.** When the island starts loading, which is once the page is parsed (`DOMContentLoaded`): a script further down the page than the island is found. From then on the island watches the script (a `MutationObserver` on its text) until the app unmounts: new text is new props, passed to the app's `update` (state kept). Text that is not a JSON object is a `props` error; the app keeps the props it had.
- **What it does not follow.** The island holds the element it found. A script added after the island started, or one that replaces it under the same id, is not seen: set `props-from` again (even to the same id) and the island looks the id up again. That is also how an island whose script was missing recovers.
- A `props` attribute or property wins while it is there; remove the attribute and the island reads the script again.

```js
// Every island reading #product updates
document.getElementById('product').textContent = JSON.stringify({ sku: 'A-200', currency: 'EUR' })
```

On a page that requires [Trusted Types](./csp#trusted-types), a script's `textContent` takes only a `TrustedScript`: change its text node instead (`script.firstChild.data = json`), or set the text through a policy of the page's own.

#### From a Script Child

A server template can also write the props as the island's child, a `<script type="application/json">`, instead of an attribute:

```html
<mariner-island name="cart">
  <script type="application/json">
    { "currency": "EUR", "items": 3 }
  </script>
  <p>Loading the cart…</p>
</mariner-island>
```

- The script must be a **direct child** of the island; the first one counts. A browser never runs a script of type `application/json`, and it shows nothing: the rest of the children are the fallback as usual.
- It is read **once**, when the island starts loading. A `props` attribute or a `props` property wins, and so does `props-from`: with any of them, the script is ignored. To change the props later, set the attribute or the property (or use [`props-from`](#from-a-script-elsewhere-props-from), which follows its script).
- Text that is not a JSON object is an error in the `props` phase, as for the attribute.
- A `<script type="application/json" data-mariner="cargo">` is not props: `data-mariner` names what a script is for, and only `props` (or none) is read as props. (The `cargo` value is kept for a later version that may carry cargo in the page.)

### Escaping in Each Template Engine

Props can be an attribute or a [script in the island](#from-a-script-child). Both forms are plain HTML, and each needs its own escaping:

| Form                                     | What the browser does with the text                                                                   | Must not appear                                                                 |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `props="…"` / `props='…'` (an attribute) | Decodes character references (`&quot;`, `&#39;`, `&amp;`, …) and hands the island the decoded value   | The attribute's own quote character, unescaped                                  |
| `<script type="application/json">`       | Nothing: script content is raw text, no references are decoded, so it must be JSON exactly as written | `</script` (it ends the element) and `<!--`: escape `<` in the JSON as `\u003C` |

So for an attribute, **HTML-escape the JSON** (what template engines do by default when they print a string); for a script, **do not HTML-escape it**, but write it with `<` (and `>`, `&`) as JSON's `\u003C` escapes, which `JSON.parse` turns back into the same characters. The examples below do that for each engine, as its documentation says; `props` is the data, `{ "title": "…" }`, in the template's context.

**Twig** (Symfony):

```twig
<mariner-island name="app1" props="{{ props|json_encode|e('html') }}"></mariner-island>

<mariner-island name="app1">
  <script type="application/json">{{ props|json_encode(constant('JSON_HEX_TAG') b-or constant('JSON_HEX_AMP'))|raw }}</script>
</mariner-island>
```

The `html` strategy "escapes a string for the HTML body context, or for HTML attributes values inside quotes", with PHP's `htmlspecialchars` ([Twig: escape](https://twig.symfony.com/doc/3.x/filters/escape.html)), which turns `"` into `&quot;` ([PHP: htmlspecialchars](https://www.php.net/manual/en/function.htmlspecialchars.php)); with automatic escaping on, Twig "tries to not double-escape" what `e` escaped. In the script, `json_encode` takes PHP's flags ([Twig: json_encode](https://twig.symfony.com/doc/3.x/filters/json_encode.html)): for `JSON_HEX_TAG` "All `<` and `>` are converted to `\u003C` and `\u003E`", for `JSON_HEX_AMP` "All `&` are converted to `\u0026`" ([PHP: JSON constants](https://www.php.net/manual/en/json.constants.php)); `raw` keeps Twig from HTML-escaping it ([Twig: raw](https://twig.symfony.com/doc/3.x/filters/raw.html)). Never put `raw` on an attribute value (the escape docs say so too).

**Blade** (Laravel):

```blade
<mariner-island name="app1" props="{{ json_encode($props) }}"></mariner-island>

<mariner-island name="app1">
  <script type="application/json">{!! json_encode($props, JSON_HEX_TAG | JSON_HEX_AMP) !!}</script>
</mariner-island>
```

::: v-pre
Blade's `{{ }}` echo statements "are automatically sent through PHP's `htmlspecialchars` function" ([Laravel: Blade, Displaying Data](https://laravel.com/docs/12.x/blade#displaying-data)), so the attribute gets `&quot;`. `{!! !!}` echoes without escaping ([Displaying Unescaped Data](https://laravel.com/docs/12.x/blade#displaying-unescaped-data)), so the script's JSON carries PHP's `JSON_HEX_TAG`/`JSON_HEX_AMP` escapes instead. `Js::from` is not for either form: it returns "a string `JSON.parse` JavaScript statement" ([Rendering JSON](https://laravel.com/docs/12.x/blade#rendering-json)), JavaScript for an inline script, not JSON.
:::

**Razor** (ASP.NET Core):

```razor
@using System.Text.Json

<mariner-island name="app1" props="@JsonSerializer.Serialize(Model.Props)"></mariner-island>

<mariner-island name="app1">
  <script type="application/json">@Html.Raw(JsonSerializer.Serialize(Model.Props))</script>
</mariner-island>
```

`JsonSerializer.Serialize` returns a string, and "C# expressions that evaluate to a string are HTML encoded" ([Razor syntax: Expression encoding](https://learn.microsoft.com/en-us/aspnet/core/mvc/views/razor#expression-encoding)), with attribute encoding rules: `<"123">` renders as `&lt;&quot;123&quot;&gt;` ([Prevent XSS: HTML encoding with Razor](https://learn.microsoft.com/en-us/aspnet/core/security/cross-site-scripting#explore-html-encoding-with-razor)). In the script the string must not be encoded, so `Html.Raw` writes it as it is; that is safe because System.Text.Json's default encoder escapes "HTML-sensitive characters such as <, >, &" (`JavaScriptEncoder.UnsafeRelaxedJsonEscaping`'s docs say it does not, "unlike the Default encoder": [UnsafeRelaxedJsonEscaping](https://learn.microsoft.com/en-us/dotnet/api/system.text.encodings.web.javascriptencoder.unsaferelaxedjsonescaping)); keep the default options here, never `UnsafeRelaxedJsonEscaping` ([Character encoding](https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/character-encoding)). Do not use `@Json.Serialize(…)` for these: it returns `IHtmlContent` ([IJsonHelper.Serialize](https://learn.microsoft.com/en-us/dotnet/api/microsoft.aspnetcore.mvc.rendering.ijsonhelper.serialize)), which Razor writes without encoding, so JSON's `"` would end a `props="…"` attribute, and its escaping follows the app's MVC JSON settings (Newtonsoft.Json with `AddNewtonsoftJson`: [Formatting](https://learn.microsoft.com/en-us/aspnet/core/web-api/advanced/formatting)), which the docs do not describe for HTML.

**Django**:

```jinja
{# the view: context["props_json"] = json.dumps(props) #}
<mariner-island name="app1" props="{{ props_json }}"></mariner-island>

<mariner-island name="app1">
  {{ props|json_script }}
</mariner-island>
```

Automatic escaping converts `<`, `>`, `'`, `"` and `&` ([Django: Automatic HTML escaping](https://docs.djangoproject.com/en/stable/ref/templates/language/#automatic-html-escaping)), so the JSON string `json.dumps` made is right in the attribute. `json_script` "safely outputs a Python object as JSON, wrapped in a `<script>` tag" of type `application/json`, escaping `<`, `>` and `&` ([Django: json_script](https://docs.djangoproject.com/en/stable/ref/templates/builtins/#json-script)): placed inside the island, that tag is its props script. Its id argument is optional, and an id changes nothing for the island.

**Jinja** (and Flask):

```jinja
<mariner-island name="app1" props='{{ props|tojson }}'></mariner-island>

<mariner-island name="app1">
  <script type="application/json">{{ props|tojson }}</script>
</mariner-island>
```

`tojson`'s output "is safe to render in HTML documents and `<script>` tags. The exception is in HTML attributes that are double quoted; either use single quotes or the |forceescape filter" ([Jinja: tojson](https://jinja.palletsprojects.com/en/stable/templates/#jinja-filters.tojson)): so the attribute is single-quoted. Flask's templates are Jinja's, and "Jinja's `|tojson` filter is configured to use the app's JSON provider" ([Flask: JSON Support](https://flask.palletsprojects.com/en/stable/api/#json-support)).

**Rails** (ERB):

```erb
<mariner-island name="app1" props="<%= props.to_json %>"></mariner-island>

<mariner-island name="app1">
  <script type="application/json"><%= raw json_escape(props.to_json) %></script>
</mariner-island>
```

In an attribute, `<%= %>` escapes the JSON: "any unsafe characters (including quotation marks) will be automatically escaped for you", the docs' example being `<div data-user-info="<%= current_user.to_json %>">` ([Rails: ERB::Util#json_escape](https://api.rubyonrails.org/classes/ERB/Util.html)). In a script, with `json_escape` "the `&`, `>` and `<` characters are replaced with their equivalent unicode escaped form", and "it is necessary to `raw` the result of json_escape, so that quotation marks don't get converted to `&quot;` entities" (the same page; its raw result is for scripts only, "unsafe to use inside HTML attributes").

Mariner's backend packages write the tag for you, escaped as above, and render a page's `ssr` islands on the server ([Server-Rendered HTML](#server-rendered-html-ssr)), all experimental: [Laravel](./laravel) (Blade), [Python](./python) (Jinja with FastAPI and Flask, Django), [Spring Boot](./java) (Thymeleaf), [ASP.NET Core](./dotnet) (Razor, Blazor), [Rails](./ruby) (ERB), [Go](./go) (`html/template`), [Phoenix](./elixir) (HEEx, LiveView) and [Axum](./rust) (minijinja, askama).

### What an Island Error Says

`name` is the island's `name` attribute and `src` the navigator URL it loads. `release` is the [release](./releases) the page's `importmap.js` says the app runs, when it says one (a build's map does; `sail dev`'s has none). `hydrated: true` says the app started on the server's HTML ([`ssr`](#server-rendered-html-ssr)); `info` is what the adapter said of an error, such as `'mismatch'`.

| `phase`     | What failed                                                                                                                                                  |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `props`     | The `props` attribute (or the props script) is not a JSON object, or `props-from` names no JSON script                                                       |
| `src`       | The island has neither `name` nor `src`                                                                                                                      |
| `import`    | The navigator module did not load (a 404, a network error, a syntax error)                                                                                   |
| `navigator` | The module exports no `navigator` with a `mount` function                                                                                                    |
| `mount`     | The navigator's `mount` threw, or the app's first render failed                                                                                              |
| `hydrate`   | Hydrating the server's HTML failed, which shows again ([`ssr`](#server-rendered-html-ssr)); with `info: 'mismatch'`, the HTML did not match and the app runs |
| `render`    | The app failed later: a render, a lifecycle hook, a Vue watcher or handler                                                                                   |
| `update`    | The app's `update` threw                                                                                                                                     |
| `unmount`   | The app's `unmount` threw                                                                                                                                    |

An `import` error after a `timeout` is a `TimeoutError` (`https://mfe.example.com/app1/navigator.js did not load within 8000 ms`).

`mount` and `render` come from the [adapters](./navigators#errors-and-fallbacks) too: they report an app's own failure as `mariner:error` on the element they mount into, and the island passes it on as `mariner-island:error` with the same phase. An app whose first render fails never dispatches `mariner-island:mount`, whatever its framework: a Vue app's first render runs inside `mount`, and React's comes after `mount` returns, so the island waits for it (the handle's [`ready`](./navigators#when-the-first-render-is-on-the-page)) before it says the app mounted. When it fails, the fallback shows again and the island dispatches `mariner-island:error` (`mount`).

### Server-Rendered HTML: `ssr`

::: warning Experimental
Server rendering is experimental: what is here may change in a minor release.
:::

With the `ssr` attribute, the island's children are the app's HTML as its navigator's [`render`](./navigators#server-rendering-experimental) gave it for the island's props. The island hydrates that HTML instead of mounting over it: the app starts on the nodes the page already shows.

```html
<mariner-island name="catalog" ssr>
  <script type="application/json">
    { "id": "compass" }
  </script>
  <article class="product">…what render gave for { "id": "compass" }…</article>
</mariner-island>
```

It hydrates when all of these hold, and mounts otherwise, as an island without `ssr` does:

- The `ssr` attribute is there
- The navigator has `hydrate` (the [adapters](./navigators#framework-adapters) do)
- No app has started on the island's content yet: its first start (a move, or a removal before the app loaded, does not count)
- The island holds HTML: something besides blank text and JSON scripts

Before it hydrates, the island removes its `<script type="application/json">` children (it read the props from one already), so the app finds the HTML it rendered and nothing else. It keeps a copy of the HTML as it came, as its fallback.

| What happens                                                        | The island                                                                                                                                                    |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The app hydrated                                                    | `mariner-island:mount` with `hydrated: true`                                                                                                                  |
| The HTML did not match                                              | `mariner-island:error` with `phase: 'hydrate'` and `info: 'mismatch'`, and `mariner-island:mount`: the framework rendered over what differs, and the app runs |
| Hydrating failed                                                    | Shows the server's HTML again as it came, `mariner-island:error` with `phase: 'hydrate'`                                                                      |
| It starts again (put back in a later task, another `name` or `src`) | Mounts, with the copy of the server's HTML as its fallback                                                                                                    |
| The navigator has no `hydrate`                                      | Mounts over the HTML, as without `ssr`                                                                                                                        |

The props are the island's only input: it reads no cargo for the app. From a script, [`mountIsland`](#from-javascript-mountisland) takes `ssr: true`. The HTML is what the [render service](./render-service) gives for the island (or what you render with the app's server module yourself): an app built with `ssr: true` reads the cargo the page embeds.

### Streamed Results: `stream`

::: warning Experimental
Streamed pages are part of server rendering, which is experimental: what is here may change in a minor release. The render endpoint streams its results ([NDJSON](./ssr-streaming#the-streamed-call-ndjson)), and the Laravel package has a [streamed mode](./laravel#streamed-mode).
:::

A backend may send the page at once, each island with its fallback, and append each microfrontend's server-rendered result as its render finishes ([Server Rendering](./ssr-streaming)). The island waits with `stream` and an `id`:

```html
<mariner-island id="catalog-1" name="catalog" stream props='{"id":"compass"}'>
  <p>Loading…</p>
</mariner-island>
<!-- …the rest of the page, sent at once… -->
<template data-mariner-result="catalog">
  <link rel="stylesheet" href="…/catalog/style-1a2b3c.css" data-mariner-css="catalog" nonce="…" />
  <script type="application/json" data-mariner="lighthouse" data-app="catalog">
    …
  </script>
  <template data-mariner-island="catalog-1" src="…/catalog/navigator-4d5e6f.js" ssr>…the server's HTML…</template>
</template>
<mariner-swap hidden></mariner-swap>
```

`streamedMarkup` from `mariner-fe/server` writes the result; you never write its bytes by hand. As the parser inserts `<mariner-swap>`, the runtime moves the result's head part (CSS file, cargo, Lighthouse and Pinia state) into `<head>`, hands its Lighthouse state to the page's Lighthouse if it runs already, waits for its stylesheets, then gives each island its attributes and HTML and removes `stream`. The island starts at once and hydrates that HTML as an [`ssr`](#server-rendered-html-ssr) island does. A fast microfrontend is interactive while a slow one still renders.

| What arrives                                 | The island                                                                   |
| -------------------------------------------- | ---------------------------------------------------------------------------- |
| Its result with HTML                         | Hydrates it (`hydrated: true`), with the result's pinned `src`               |
| Its result without HTML (its render failed)  | Mounts over its fallback with the result's `src`                             |
| Nothing by the end of the document           | Mounts over its fallback (`DOMContentLoaded`, which is when the stream ends) |
| A result for an island no longer in the page | Nothing: the result goes                                                     |

Load the runtime with `async`: `<script type="module" async src="…/mariner-island.js">`. A module script without it runs only once the whole document has arrived, so nothing would swap before the last result. A runtime that loads late swaps every result already in the page first. There is no inline script: under a CSP the result's tags carry the page's nonce, and moving them is no Trusted Types sink. An older runtime ignores `stream` and mounts every island over its fallback once the document ends.

A `<mariner-swap>` also starts the islands before it that wait for the end of the document (islands without `stream`): their children are complete. That is how a page streamed [in order](./ssr-streaming#writing-a-page-in-order) works: each island is written in place with its server HTML and `ssr`, followed by a bare `<mariner-swap hidden></mariner-swap>` (`inOrderMarkup` writes both), and hydrates there, before the rest of the page has arrived. A bare marker leaves the page once it has started its island, and a result's marker once it has swapped the result in. Every marker is written `hidden`, so it takes no place in the page's layout, a grid or flex container of islands included, even before the runtime runs or without JavaScript. An island the parser has already passed when the runtime loads (it has a next sibling) starts at once.

### Why Not the Tag in a Template

Inside an app, **the app owns the element and its attributes, and the island runtime owns its children**: the fallback first, then the other app's DOM. Written with children in a template or JSX (`<mariner-island name="cart">Loading…</mariner-island>`), the framework takes those children for its own:

- **Hydrating**, the framework compares the island's children with its own. The app inside may have mounted already, and its DOM is not the fallback. Vue writes the fallback back over it (it removes the nodes it did not render): the app inside runs on, its DOM gone. React gives up the server's HTML up to the nearest Suspense boundary (without one, the whole app) and renders it again: a new island, and a new instance of the app inside, its state lost.
- **Rendering again**, the framework writes the children back when they change.
- **`innerHTML`** (`v-html`) does not help in Vue: hydrating, Vue sets every prop of a custom element again, `innerHTML` included.

Mariner's components render no children their framework manages, and write the props as the island's JSON.

### `MarinerIsland` in Each Framework

It is in the adapter's entry (`mariner-fe/navigator/vue`, `/react`, `/preact`, `/svelte`, `/solid`, `/lit`), and the same component is in its `/server` entry.

Vue's `class` and `style`, React's `className`, Preact's `class` or `className`, and Svelte's, Solid's and Lit's `class`, go on the element. Preact's has React's props and behavior. Svelte's writes the element once and its attributes as they change, and so does Solid's. Lit's is a directive in a template, `${MarinerIsland({ name: 'cart', props: { currency }, fallback: 'Loading the cart…', class: 'cart' })}`: its fallback is the template's static text, so a later render never touches the island's children. It is in the Lit app's shadow root, where the inner app's CSS, injected into the document, does not reach.

Vue, Svelte, Solid and Lit write the `props` attribute. React 19 and Preact set the element's `props` property to the same JSON, which the island takes as it takes the attribute; React 18 writes the attribute.

### Plain JavaScript: `islandHtml`

`islandHtml(options)` from `mariner-fe/navigator` is the island's HTML as a string, every value escaped: for a hand-written navigator's [`render`](./ssr-apps#plain-javascript-apps), and for its `mount` through `innerHTML`. It takes `MarinerIsland`'s options (`name`, `src`, `props`, `loading`, `timeout`, `id`, `fallback`). New props go to the island's `props`, never into its children:

```js
import { defineNavigator, escapeHtml, islandHtml, resolveTarget } from 'mariner-fe/navigator'

const html = (props) =>
  `<aside class="sidebar"><h2>${escapeHtml(props.title)}</h2>` +
  islandHtml({ name: 'cart', props: { currency: props.currency }, fallback: 'Loading the cart…' }) +
  '</aside>'

/** On mount's nodes or the server's */
const attach = (element) => {
  const title = element.querySelector('h2')
  const island = element.querySelector('mariner-island')
  return {
    update(next) {
      title.textContent = next.title
      island.props = { currency: next.currency }
    },
    unmount: () => element.replaceChildren(),
  }
}

export const navigator = defineNavigator({
  mount(target, props = {}) {
    const element = resolveTarget(target)
    element.innerHTML = html(props)
    return attach(element)
  },
  render: async (props = {}) => ({ html: html(props) }),
  hydrate: (target) => attach(resolveTarget(target)),
})
```

```js
islandHtml({ name: 'cart', props: { currency: 'EUR' }, fallback: 'Loading <cart>' })
// '<mariner-island name="cart" props="{&quot;currency&quot;:&quot;EUR&quot;}">Loading &lt;cart&gt;</mariner-island>'
```

### Instances

Each island is one instance of its app, with its own state: two `<mariner-island name="app1">` on a page are two mounts of app1's navigator. However many islands name it, a navigator module is imported once per URL. A failed import is tried again by the next island that needs it.

What the app's module holds is shared by its islands: module-level state, a Pinia store from `navigator:shared`, and the [cargo](./cargo) data.

### Islands and the Page: Lighthouse

Props go into an island; to hear from the apps (an item added to the cart, a user signed in), the page listens with [Lighthouse](./lighthouse), whatever framework each island runs. Load the dir's `importmap.js` before the module (it maps `mariner-fe/lighthouse` to the page's one copy) and import it by name:

```html
<script src="https://mfe.example.com/importmap.js"></script>
<script type="module" src="https://mfe.example.com/mariner-island.js"></script>

<p id="cart-log"></p>
<mariner-island name="app1"></mariner-island>
<mariner-island name="app3" loading="idle"></mariner-island>

<script type="module">
  import { defineBeacon, on } from 'mariner-fe/lighthouse'

  on('cart:add', (item, { app }) => {
    document.getElementById('cart-log').textContent = `${app} added ${item.name}`
  })
  defineBeacon('user', { initial: { id: 42 } }) // the page may define and set any beacon, owned or not
</script>
```

The islands' apps share the same beacons and events: app1 (Vue) adds to the cart, app3 (React) shows the total and clears it through the cart's action, each island of an app mounting another instance on the same state. The page's listener works whichever island loads first, or none yet. Lighthouse's errors are `mariner:error` events on `document` with `phase: 'lighthouse'`; an island does not relay them as `mariner-island:error` (they belong to no island).

### Islands and the URL: Helm

Islands of apps on [Helm](./helm), the page router, share the page's URL: each renders its app's page for it, and nothing at another app's URL. A page with a catalog island and an orders island is one site to the visitor: a link in the catalog to `orders:order` shows the order in the orders island, in one history entry, and back returns to the catalog. A link click in an island is that island's app's navigation (`mariner-helm:navigate`'s `app`, the guards' `app`). The host page imports `mariner-fe/helm` by the map's name, like Lighthouse, to build links by name or add guards. The server answers every URL of the apps with the page, since a reload or a deep link loads it there.

### Typed Islands

[`sail generate`](./type-generation) adds a global `MarinerIslands` interface to `.mariner/mariner.d.ts`, with the props of every TypeScript app that exports a navigator:

```ts
interface MarinerIslands {
  app1: import('mariner-fe/navigator').NavigatorProps<typeof import('navigator:app1').navigator>
  app3: import('mariner-fe/navigator').NavigatorProps<typeof import('navigator:app3').navigator>
}
```

The element's types come with `mariner-fe/island`: a TypeScript file that imports it, or only its types, sees them. `document.querySelector('mariner-island')` and `document.createElement('mariner-island')` give a `MarinerIslandElement`, the events are typed, and `MarinerIslandElement<'app1'>` types `props` from the map:

```ts
import type { MarinerIslandElement } from 'mariner-fe/island'

const island = document.querySelector<MarinerIslandElement<'app1'>>('mariner-island[name="app1"]')
if (island) island.props = { title: 'Hello' } // { title?: string }

document.addEventListener('mariner-island:error', (event) => {
  console.warn(event.detail.phase) // 'props' | 'src' | 'import' | …
})
```

A name the map does not have, or a plain `MarinerIslandElement`, takes any object.

### Styling

The app renders into the island itself, in the light DOM (no shadow root): the app's own CSS applies, and so does the page's. A custom element is inline by default; for an app, a block is usually what you want:

```css
mariner-island {
  display: block;
}
```

Do not use `display: contents` on an island with `loading="visible"`: it has no box, so it never scrolls into view.

An app's global CSS reaches the whole page once the app mounts. The Vite templates' `style.css`, for one, makes the `body` a centering flex row (`body { display: flex; place-items: center }`), which puts the islands side by side and can bring a `loading="visible"` island into view at once. Keep such rules out of an app meant for islands, or give the page's content a block container of its own (`<main style="width: 100%">`), as the playground's `client/index/islands.html` does.

### Cross-Origin

A page on another origin loads the runtime by its full URL, and its islands resolve next to it:

```html
<!-- on https://shop.example.com -->
<script type="module" src="https://mfe.example.com/mariner-island.js"></script>
<mariner-island name="app1"></mariner-island>
```

Module scripts from another origin need CORS headers: `sail dev` and `sail serve` send them on every response. Another server or CDN serving the dist dir must send them too (`Access-Control-Allow-Origin`).

#### Release Choice Without a Map

A page with the build's `importmap.js` gets each app's [release](./releases) from the map: an override, the canary side of this browser, or the live one, pinned by the entry's URL. A page with the island runtime alone has no map, and its islands' module imports (to another origin) send no cookies, so the server could not tell which side of a canary the browser is on. The runtime then asks: once per page load, before the first island imports its app, it fetches `{base}_mariner/choice` (next to the runtime) **with credentials**. `sail serve`, the Nitro module and a handler at the edge answer with the entry of every app whose release the request decides (a canary, an override), as JSON, and set the seed cookie on a first visit, so the browser keeps its side across loads:

```json
{ "version": 1, "entries": { "app1": "app1/navigator-3fa94c1e.js" }, "releases": { "app1": "v1.4.1" }, "cargo": {} }
```

Apps the answer leaves out (live for everyone) load their `navigator.js`; the releases go to `window.__MARINER__.releases` (measures and errors carry them). A server without the endpoint (a static host: a `404`) is remembered for the tab (`sessionStorage`), and the islands load `navigator.js` from then on. `sail dev` answers with no entries. The request is skipped when the page has a map (it notes the releases) and for an island with `src`.

What it needs:

- **The cookie to reach the server.** The fetch is credentialed, so the seed and override cookies go same-site (`www.example.com` → `mfe.example.com`, or two ports of one host) and cross-site only where the browser allows third-party cookies; the server answers credentialed CORS. Cross-site in Safari or Firefox, a canary picks a side per load: use the map and `?mariner=`.
- **CSP**: `connect-src` must allow the apps' origin, as `script-src` does.
- **One choice per page**: an app's `navigator.js` that another app imports by URL (`navigator:*` without a map is a URL) is decided again by the server, without the cookie. Where apps import each other and a canary matters, use the map.

### From a Bundler

An app or a host page built with a bundler can define the element itself:

```ts
import { setIslandBase } from 'mariner-fe/island'

// Names resolve to https://cdn.example.com/mfe/{name}/navigator.js
setIslandBase('https://cdn.example.com/mfe/')
```

Importing `mariner-fe/island` defines `<mariner-island>` (unless it is defined already; outside a browser it does nothing). The module is then served from the bundle, so the directory of its URL is not where the apps are: call `setIslandBase()` with the Mariner server's URL before the islands start loading, or give each island a `src`. `islandBase()` returns the URL in use.

The island imports navigators with a dynamic `import()` of a URL, marked `/* @vite-ignore */`: Vite leaves it alone, and the browser loads the navigator. webpack would try to bundle it: with webpack, load `mariner-island.js` by URL instead, or configure webpack to leave that `import()` alone.

### The Runtime

`mariner-island.js` defines the element. It is one module script with no imports (about 10 kB minified, 3.9 kB gzipped), served next to the apps:

| Command                 | Where                                                                                                                                                                                                    |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sail dev`              | `http://localhost:3000/mariner-island.js` (`/{rootBase}/mariner-island.js`), readable, read from mariner-fe's own build on each request                                                                  |
| `sail build`            | `dist/{rootBase}/mariner-island.js`, minified, and the same bytes as `mariner-island-[hash].js` with its sourcemap and the record `mariner-island.json`, in a linked build and with `--import-map` alike |
| `sail serve`            | `mariner-island.js` with `Cache-Control: no-cache` (its URL stays the same from build to build), `mariner-island-[hash].js` `immutable`                                                                  |
| `sail link`, `sail map` | A dist dir merged from separate builds gets the newest runtime it has (or the running `sail`'s, when it is newer): see [Versions](#versions)                                                             |

The [dev index page](./dev-server#dev-index-page) (`http://localhost:3000/`) shows the runtime's script tag and an island tag for every app, and links each app's [preview page](./preview), where it runs as an island. No app can take the runtime's URL: app names contain no dots.

Load it with a module script from where the apps are served: the `name` of an island resolves next to the runtime.

#### The Stable Name or the Hashed One

A build writes the runtime twice, the same bytes under two names:

| File                       | Cache                                                       | Use it                                                                                                                                                                         |
| -------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `mariner-island.js`        | Revalidated (`no-cache` in `sail serve`)                    | In templates and static HTML, which cannot know a hash: the URL never changes, a new build is picked up at once                                                                |
| `mariner-island-[hash].js` | `immutable` in `sail serve` and the [Nitro module](./nitro) | When the page learns the name at run time, or its server renders it from the record: cached for good, with an integrity to check (`<script integrity>`, an `Integrity-Policy`) |

The hashed name is in two places:

- **`window.__MARINER__.island`**, set by every build's `importmap.js` (linked and `--import-map`, `sail serve`'s too): `{ url, integrity, version }`, the full URL next to the map. A page that loads the map can import the runtime by it:

  ```html
  <script src="https://mfe.example.com/importmap.js"></script>
  <script type="module">
    await import(window.__MARINER__.island.url)
  </script>
  ```

  `sail dev`'s map sets it too, to its own readable `mariner-island.js` (`{ url, version }`, no integrity).

- **`mariner-island.json`** in the dist dir, for a server that renders the tag:

  ```json
  {
    "version": 1,
    "mariner": "3.0.0",
    "file": "mariner-island-Ab3dE7fG.js",
    "integrity": "sha384-…",
    "map": "mariner-island-Ab3dE7fG.js.map"
  }
  ```

  ```html
  <script
    type="module"
    src="https://mfe.example.com/mariner-island-Ab3dE7fG.js"
    integrity="sha384-…"
    crossorigin
  ></script>
  ```

Both files end with `//# sourceMappingURL=mariner-island-[hash].js.map`: the browser's DevTools show the readable source. A runtime that stops being current stays in the dir (a cached page may still ask for it); [`sail link --prune`](./releases#pruning) deletes it after the grace period.

#### Versions

The runtime's first line names the mariner-fe that built it (`/*! mariner-island.js · mariner-fe 3.0.0 */`), as does the record (`mariner`), and each app's `mariner-manifest.json` names the mariner-fe that built the app (`mariner`). In a dir merged from builds of different versions, each brings its own `mariner-island-[hash].js`: `sail link` and `sail map` make the newest one (by semver, the running `sail`'s own among them) the dir's `mariner-island.js` and record, whatever order the builds were copied in.

An app built by a newer mariner-fe than the dir's runtime may rely on what that runtime does not have yet. `sail build`, `sail link` and [`sail doctor`](../api/cli/check#sail-doctor) warn then, naming the apps (here `sail link`):

```text
dist/mariner-island.js is mariner-fe 3.0.0, older than what built cart (3.1.0): run sail link with mariner-fe 3.1.0 or later
```

### Performance

Each island measures how long its navigator module took to load: `mariner:{name}:import` (`performance.measure`, with `{ app, src }` as its detail, the island's `id` when it has one, and `release` when the page's map names one), shown under Timings in the browser's Performance panel. The adapters measure the mounts, updates and unmounts, with the `id` of the element they mount in (the island). See [Performance Measures](./navigators#performance-measures). In development, the [dev overlay](./dev-server#the-dev-overlay) lists them per app on any page, and the [preview panel](./preview#the-panel) shows each instance's last ones next to its props.

### Navigators of Contract v1

A navigator whose `mount` returns nothing (one written by hand for contract v1) still mounts in an island, with one console warning per navigator URL. Such an island cannot update or unmount its app: props changes and removal leave the app as it is. Rebuild the app with the current adapters, or return `{ update, unmount }` from `mount`: see [Migrating from 1.x/2.x](./navigators#migrating-from-1-x-2-x-contract-v1).
