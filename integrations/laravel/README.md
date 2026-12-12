# mariner-fe/laravel

Server-rendered [Mariner](https://xenossolitarius.github.io/mariner/) islands in Laravel pages (**experimental**, as server rendering is). A Blade view writes `<mariner-island … ssr>` islands. The `mariner` middleware sends them all to Mariner's render service (`sail serve --render`) in one call, and the page goes out with each app's HTML in its island and the apps' CSS and cargo in its `<head>`. When the service fails, the page goes out anyway and the islands mount in the browser.

PHP 8.3+, Laravel 12 or 13. Guide: [Laravel](https://xenossolitarius.github.io/mariner/guide/laravel).

## Install

Not on Packagist yet: install it from a checkout of the Mariner repository with a path repository.

```json
{
  "repositories": [{ "type": "path", "url": "../mariner/integrations/laravel" }]
}
```

```bash
composer require mariner-fe/laravel:@dev
```

```ini
# .env
MARINER_RENDER_URL=http://mariner.internal:3000/cdn/_mariner/render
MARINER_RENDER_SECRET=…        # sail serve's SAIL_RENDER_SECRET
MARINER_RENDER_TIMEOUT=1.5     # seconds
MARINER_PAGE_FORM=render       # render (the default) or pipe
# MARINER_RENDER_SOCKET=/run/mariner/mariner.sock   # Mariner on this host: sail serve --render --socket <path>
```

`php artisan vendor:publish --tag=mariner-config` writes `config/mariner.php`: `url`, `socket`, `secret`, `timeout`, `form`, `forward_headers` (`cookie`, `mariner-release`, `accept-language`, `user-agent`), `forward_cookies` (`null`: all) and `island_redirects` (`MARINER_ISLAND_REDIRECTS`; `true`: a buffered page whose island redirected while it rendered is a `302` there, in place of the island redirecting in the browser).

With `socket` set, every call connects to that Unix domain socket (`CURLOPT_UNIX_SOCKET_PATH`) in place of the URL's host and port; the URL still names the path and the `Host` header (`http://localhost/cdn/_mariner/render`), and the socket carries plain HTTP. The file's mode and owner decide who may call; keep the secret.

## Use

```php
Route::get('/shop', ShopController::class)->middleware('mariner');
```

```blade
@mariner('catalog', ['category' => $category], ['id' => 'catalog-1', 'loading' => 'visible'])
```

```html
<mariner-island name="catalog" ssr id="catalog-1" loading="visible" props='{"category":"boots"}'></mariner-island>
```

For a streamed response, which the middleware cannot change, render each island where it goes. Each call carries the page view's context to the next:

```php
use Mariner\Laravel\Facades\Mariner;

echo Mariner::island('catalog', ['category' => $category], ['id' => 'catalog-1']);
```

| API                                    | What it does                                                                                                                                                                                                                                |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mariner` middleware (`RenderIslands`) | For a `200` HTML response that is not streamed or a file: one `POST` with the page's `ssr` islands, each island's `html` and `attributes` (`src`, `ssr`) put in, `head` before `</head>`, `cookies` set, `no-store` when the answer says so |
| `@mariner(app, props, options)`        | The island tag, escaped as the Islands guide says; `'ssr' => false` leaves out `ssr`                                                                                                                                                        |
| `Mariner::island(app, props, options)` | One island rendered now, preceded by the head part the call gave                                                                                                                                                                            |
| `Mariner::tag(app, props, options)`    | What `@mariner` writes, as an `HtmlString`                                                                                                                                                                                                  |

A failed call (a timeout, a connection failure, an error status, an answer that is not JSON) logs one warning. The page keeps its content, but its islands lose `ssr`, so each app mounts in the browser over its fallback.

With `MARINER_PAGE_FORM=pipe` the middleware posts the finished page as it is to Mariner's page endpoint (`POST /{rootBase}/_mariner/page`, the render URL's sibling, `Content-Type: text/html`, the metadata as `Mariner-*` headers) and sends Mariner's answer, the page with its islands rendered, to the browser as it arrives: read whole when buffered, written part by part when streamed (`MARINER_STREAM` or the route's `mariner:stream`, `mariner:in-order`). Its timeout runs until the answer's first byte; until then a failure sends the page as it was, without `ssr`. A page whose view called `Mariner::island()` first, or in a charset other than UTF-8, keeps the render calls. The guide's "The pipe form" says how to choose.

## Develop

```bash
composer install
composer test    # PHPUnit with Orchestra Testbench and Http::fake()
composer lint    # PHP_CodeSniffer, PSR-12
```

`tests/Integration/EndpointTest.php` runs against a real render service only when `MARINER_RENDER_URL` is set. From the repository's root, with the playground's `ssr` fleet:

```bash
node packages/mariner/bin/index.mjs build -f ssr --rootBase laravel-it
SAIL_RENDER_SECRET=dev node packages/mariner/bin/index.mjs serve --render --rootBase laravel-it --port 4950
# in integrations/laravel
MARINER_RENDER_URL=http://localhost:4950/laravel-it/_mariner/render MARINER_RENDER_SECRET=dev composer test
```

`MARINER_RENDER_APPS` names the apps it renders (default `tides,logbook`). The same test pipes pages through the page endpoint too, buffered and in both orders. `tests/PipeEndpointTest.php` runs the pipe against the repository's fake page endpoint (`integrations/fixtures/page-endpoint.mjs`, Node), skipped without Node.

MIT License.
