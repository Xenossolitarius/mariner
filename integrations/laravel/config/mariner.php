<?php

return [

    /*
    |--------------------------------------------------------------------------
    | Render service
    |--------------------------------------------------------------------------
    |
    | The URL of Mariner's render service: `sail serve --render` answers
    | POST /{rootBase}/_mariner/render. Empty: nothing is rendered on the
    | server, and the islands mount in the browser.
    |
    */

    'url' => env('MARINER_RENDER_URL'),

    /*
    | A Unix domain socket the calls connect to in place of the URL's host
    | and port (`sail serve --render --socket <path>`, Mariner on the same
    | host: a VM, or one Kubernetes pod with the socket in a shared volume).
    | The URL still names the call's path and `Host` header; the socket
    | carries plain HTTP. The file's mode and owner say who may call; the
    | secret stays. Empty: TCP, at the URL.
    */

    'socket' => env('MARINER_RENDER_SOCKET'),

    /*
    | The server's SAIL_RENDER_SECRET, sent as `Authorization: Bearer …`.
    */

    'secret' => env('MARINER_RENDER_SECRET'),

    /*
    | Seconds one call may take, connecting included. Past it the page goes
    | out with its islands rendering in the browser. Keep `sail serve
    | --render-timeout` (milliseconds) below it, so one slow app fails alone.
    */

    'timeout' => (float) env('MARINER_RENDER_TIMEOUT', 1.5),

    /*
    | How the middleware has a page's ssr islands rendered. `render`: through
    | the render endpoint, the package placing each island's HTML in the page
    | itself (one call per page or per microfrontend, see `calls`; streamed
    | on its own, see `stream`). `pipe`: through the page endpoint's pipe
    | (POST /{rootBase}/_mariner/page, the same server): the page goes to
    | Mariner as it is, and Mariner's answer, the page with its islands
    | rendered, goes to the browser as it arrives, buffered or streamed (see
    | `stream`); `timeout` then bounds the call until the answer's first byte
    | (a page that fails before it goes out with its islands mounting in the
    | browser), after which the answer takes as long as it takes. A page the
    | pipe cannot take renders as `render` does: one whose page view called
    | the render service already (Mariner::island()), one in a charset other
    | than UTF-8. Mariner::island() always calls the render endpoint.
    */

    'form' => env('MARINER_PAGE_FORM', 'render'),

    /*
    | Keep the connections to the render service open across requests (PHP
    | 8.5+: a persistent curl share in each PHP-FPM child), so a page view
    | opens none. Without it each call opens a connection, whose port the
    | system then holds for a minute or so (TIME_WAIT): at a few hundred
    | calls a second the ports run out, and with `sail serve --workers` each
    | new connection also goes through the cluster's primary. Before PHP 8.5
    | this does nothing.
    */

    'reuse_connections' => env('MARINER_REUSE_CONNECTIONS', true),

    /*
    | How a page's ssr islands are sent: `page`, one call for the page; `app`,
    | one call per microfrontend, in parallel (any instance of the service
    | may answer each). Both give the same page.
    */

    'calls' => env('MARINER_CALLS', 'page'),

    /*
    | Streamed mode: the page goes out as its islands render, never waiting
    | for all of them. `true` (or `any-order`): the page at once with each
    | ssr island showing its fallback, then each microfrontend's server HTML
    | as its render finishes, which the island runtime swaps in and hydrates.
    | `in-order`: the page top to bottom, each island written in its place
    | once its microfrontend's HTML came (what follows a slow island waits for
    | it), visible without JavaScript. Both send each app's stylesheet and
    | module in <head> before any HTML (see stream_head_wait). The page goes
    | out `no-store, private`, and the canary seed cookie is set for every
    | visitor without one. A route picks with `mariner:stream`,
    | `mariner:in-order` or `mariner:buffered`. Needs zlib.output_compression
    | off and no buffering proxy (the response says `X-Accel-Buffering: no`).
    */

    'stream' => env('MARINER_STREAM', false),

    /*
    | Seconds a streamed page, the top of its <head> sent, waits for the
    | calls' first lines (each app's stylesheet and module, known before any
    | render: milliseconds) to write them before </head>. Past it the page
    | goes on, and they are written where the stream is when they come.
    */

    'stream_head_wait' => (float) env('MARINER_STREAM_HEAD_WAIT', 1),

    /*
    | The page base of Helm, Mariner's page router (`/shop`; empty: none), as
    | the page gives it to the browser (`window.__MARINER__.helm.base`): the
    | apps' routes match the page URL's path under it. The middleware takes
    | another for its routes (`mariner:/shop`), Mariner::island() a `base`
    | option.
    */

    'base' => env('MARINER_BASE'),

    /*
    | An island's redirect as the page's. An app may navigate while it renders
    | on the server (its router's redirect(), a guard). `false`: the page goes
    | out with that island left to the browser, where its app navigates.
    | `true`: a page rendered buffered is a 302 to where the first such island
    | went, in place of the page. Not a streamed page (its status has left) nor
    | Mariner::island(). In proxy mode it tells Mariner the same
    | (`Mariner-Island-Redirects: 1`).
    */

    'island_redirects' => env('MARINER_ISLAND_REDIRECTS', false),

    /*
    | Proxy mode: Mariner stands in front of this site (`sail serve --proxy`)
    | and renders the pages' ssr islands itself. The middleware then makes no
    | render calls and does not stream: it leaves the islands' `ssr`, writes
    | the cargo scripts (Mariner::cargo()) and tells Mariner how to send the
    | page (`Mariner-Stream`, from `stream` or the route's parameter), its
    | base (`Mariner-Base`) and what an island's redirect does (see
    | island_redirects); Mariner::island() writes the bare tag. On for a
    | request Mariner sent (its `Mariner-Proxy` header) whatever this says;
    | `true` for every request.
    */

    'proxy' => env('MARINER_PROXY', false),

    /*
    | The page request's headers sent along: the release choice reads
    | `cookie` (mariner_seed, mariner_release) and `mariner-release`, and the
    | apps' render() gets them all in its request.
    */

    'forward_headers' => ['cookie', 'mariner-release', 'accept-language', 'user-agent'],

    /*
    | The cookies of the forwarded Cookie header: null sends them all, a list
    | only those, such as ['mariner_seed', 'mariner_release'].
    */

    'forward_cookies' => null,

];
