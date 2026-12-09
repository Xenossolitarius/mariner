<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Mariner in Laravel · {{ $mode }}</title>
  {{-- sail dev's import map first (React Fast Refresh, the dev CSS links removed once an app mounted), then the
       island runtime, async: a streamed page's results swap in before the document ends. Behind `sail dev --proxy`
       both come from the page's own origin, under the proxy's root base --}}
  @php($scripts = $proxied ? $root : $dev)
  <script src="{{ $scripts }}/importmap.js"></script>
  <script type="module" async src="{{ $scripts }}/mariner-island.js"></script>
  <style>
    body { font: 15px/1.5 system-ui, sans-serif; margin: 0; background: #f4f6f8; color: #1d2733; }
    header, main, section { max-width: 1100px; margin: 0 auto; padding: 16px 24px; }
    header { padding-top: 24px; }
    h1 { font-size: 22px; margin: 0 0 4px; }
    h2 { font-size: 16px; margin: 8px 0; }
    p { margin: 4px 0; }
    nav { margin: 8px 0 4px; }
    nav a { margin-right: 12px; }
    nav a[aria-current] { font-weight: 600; text-decoration: none; color: inherit; }
    form { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 12px 20px; margin: 12px 0 0;
      padding: 12px 16px; background: #fff; border: 1px solid #e2e6ea; border-radius: 8px; }
    .field { display: grid; gap: 2px; align-content: start; }
    .field > span { font-size: 13px; font-weight: 600; }
    .field small { font-size: 12px; color: #5b6876; }
    .field input[type=text] { font: inherit; padding: 4px 8px; }
    .check { display: flex; gap: 6px; align-items: baseline; font-size: 13px; font-weight: 600; }
    .actions { display: flex; align-items: end; }
    .islands { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 16px; }
    table { border-collapse: collapse; width: 100%; background: #fff; font-size: 13px; }
    th, td { text-align: left; padding: 6px 10px; border-bottom: 1px solid #e2e6ea; vertical-align: top; }
    code, pre { font: 12px/1.4 ui-monospace, monospace; }
    pre { margin: 4px 0 0; white-space: pre-wrap; word-break: break-word; max-height: 320px; overflow: auto; }
    .muted { color: #5b6876; }
    .flows { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 12px 20px; margin: 8px 0 16px; }
    .flows div { background: #fff; border: 1px solid #e2e6ea; border-radius: 8px; padding: 10px 14px; font-size: 14px; }
    .flows h3 { font-size: 14px; margin: 0 0 4px; }
  </style>
</head>
<body>
  <header>
    <h1>Mariner in a Laravel page</h1>
    <p class="muted">
      @if ($proxied)
        Testbench's workbench (<code>composer preview</code>) with Mariner in front: <code>sail dev --proxy</code>
        @if ($front !== '') on <code>{{ $front }}</code> @endif sends each request on to Laravel with its
        <code>Mariner-Proxy</code> header, so the <code>mariner</code> middleware renders nothing: it answers with the
        <code>ssr</code> islands as they are, the cargo scripts and <code>Mariner-Stream</code>. <code>sail dev</code>
        renders the islands through the apps' Vite servers as the page passes; the island runtime then hydrates them.
      @else
        Testbench's workbench (<code>composer preview</code>). The <code>mariner</code> middleware sends the page's
        <code>ssr</code> islands to <code>sail dev</code>'s render endpoint ({{ $dev }}/_mariner/render) and puts the
        server's HTML in place; the island runtime then hydrates it.
      @endif
    </p>
    @php($query = request()->query())
    <nav>
      <a href="/?{{ http_build_query($query) }}" @if ($mode === 'buffered') aria-current="page" @endif>Buffered</a>
      <a href="/stream?{{ http_build_query($query) }}" @if ($mode === 'stream') aria-current="page" @endif>Streamed, any order</a>
      <a href="/in-order?{{ http_build_query($query) }}" @if ($mode === 'in-order') aria-current="page" @endif>Streamed, in order</a>
    </nav>
    <p class="muted">
      @if ($mode === 'buffered')
        Buffered: {{ $proxied ? 'Mariner' : 'Laravel' }} waits for the render calls, then sends the whole page with
        each island's HTML in place.
      @elseif ($mode === 'stream')
        Streamed in any order: the page goes out at once with each island's fallback; each app's HTML follows at the
        end of the body as its render finishes, and the island runtime swaps it in.
      @else
        Streamed in order: the page goes out top to bottom, each island written in its place once its app's HTML
        came (what follows a slow island waits for it); readable without JavaScript.
      @endif
      @if ($proxied)
        Laravel answers the whole page with <code>Mariner-Stream: {{ ['buffered' => 'buffered', 'stream' => 'any-order', 'in-order' => 'in-order'][$mode] }}</code>
        (the route's <code>mariner:{{ $mode }}</code>); Mariner sends it that way.
      @endif
    </p>
    <form method="get">
      <label class="field">
        <span>Station</span>
        <input type="text" name="station" value="{{ $station }}">
        <small>buoy's <code>station</code>, sent by Laravel in <code>Mariner::cargo('buoy', …)</code>: the card's
          title. buoy's <code>render</code> escapes it.</small>
      </label>
      <label class="field">
        <span>Note</span>
        <input type="text" name="note" value="{{ $note }}">
        <small>A reading in the same cargo. HTML in it shows as text: JSON in the page, escaped in the card by
          <code>escapeHtml</code>.</small>
      </label>
      <div class="field">
        <label class="check"><input type="checkbox" name="backend" value="0" @checked(! $backend)> buoy's own cargo.js</label>
        <small>Laravel sends no cargo: buoy's <code>cargo.js</code> runs instead (on the server for a render, else
          when buoy's code asks), and the card's "cargo run" counts it.</small>
      </div>
      <div class="field">
        <label class="check"><input type="checkbox" name="calls" value="app" @checked($calls === 'app')> One call per app</label>
        <small>
          @if ($proxied)
            Behind Mariner, Laravel makes no render call, so this does nothing here: Mariner makes one call for a
            buffered page and one per microfrontend for a streamed one.
          @else
            <code>mariner.calls = app</code>: one render call per microfrontend, in parallel, each with only its own
            app's cargo. The page comes out the same.
          @endif
        </small>
      </div>
      <div class="field">
        <label class="check"><input type="checkbox" name="ssr" value="0" @checked(! $ssr)> Browser only</label>
        <small>The islands without <code>ssr</code>: no render call, nothing on the server. tides and logbook fetch
          their cargo; buoy reads the cargo script Laravel writes into the page.</small>
      </div>
      <div class="actions"><button type="submit">Render</button></div>
    </form>
  </header>

  <main class="islands">
    @mariner('tides', null, ['id' => 'tides', 'ssr' => $ssr])
    @mariner('logbook', null, ['id' => 'logbook', 'ssr' => $ssr])
    @mariner('buoy', null, ['id' => 'buoy', 'ssr' => $ssr])
  </main>
  <p class="muted">
    The banner below is Harbor's <code>promo</code>, built without <code>ssr: true</code> and written with <code>'client'</code>: the
    middleware leaves its island out of every call, in every mode, and the browser mounts it next to the rendered ones.
  </p>
  <div class="islands">
    @mariner('promo', null, ['client', 'id' => 'promo'])
  </div>

  <section>
    <h2>Where each app's cargo comes from</h2>
    <div class="flows">
      <div>
        <h3>Sent by the page</h3>
        The page carries <code>&lt;script type="application/json" data-mariner="cargo" data-app="…"&gt;</code>. The
        render service writes it in its answer for each server-rendered app whose cargo runs per request (once per
        page view), or with the value a call gave; Laravel writes it itself for an app given
        <code>Mariner::cargo()</code> that no answer covered. A server-rendered app's code (and a <code>page</code>
        app's) reads it first: it hydrates with the very data the server rendered with, and fetches nothing.
        @if ($proxied)
          Behind Mariner, Laravel writes the script of every app given <code>Mariner::cargo()</code>; Mariner sends it
          as that app's cargo in its call and writes no second one.
        @endif
      </div>
      <div>
        <h3>Fetched by the app</h3>
        When its code finds no such script: a <code>runtime</code> app imports <code>/{app}/cargo-data.js</code>
        (<code>sail serve</code> runs its cargo for that request), an <code>inline</code> app's
        <code>navigator.js</code> comes with the data on its first line, and in <code>sail dev</code> the app imports
        its run module. A <code>build</code> app has its data in its code; a <code>page</code> app gets
        <code>null</code>. An app without <code>ssr: true</code> always fetches: its code never looks for the script.
      </div>
    </div>
    <table>
      <thead>
        <tr><th>App</th><th>This page view's cargo</th><th>In the page</th><th>Fetched by the app</th><th>Island</th></tr>
      </thead>
      <tbody id="inspector">
        @php($own = $ssr ? 'run by the render service (sail dev), once for this page view' : 'run by sail dev when the app fetches it')
        <tr data-app="tides"><td><code>tides</code><br><span class="muted">Vue · runtime</span></td><td>its <code>cargo.ts</code>, {{ $own }}</td><td class="page"></td><td class="fetched"></td><td class="state">waiting</td></tr>
        <tr data-app="logbook"><td><code>logbook</code><br><span class="muted">React · inline</span></td><td>its <code>cargo.ts</code>, {{ $own }}</td><td class="page"></td><td class="fetched"></td><td class="state">waiting</td></tr>
        <tr data-app="buoy"><td><code>buoy</code><br><span class="muted">plain JS · runtime</span></td><td>
          @if ($backend)
            Laravel: <code>Mariner::cargo('buoy', …)</code> in <code>workbench/routes/web.php</code>; its
            <code>cargo.js</code> does not run
          @else
            its <code>cargo.js</code>, {{ $own }}
          @endif
        </td><td class="page"></td><td class="fetched"></td><td class="state">waiting</td></tr>
        <tr data-app="promo"><td><code>promo</code><br><span class="muted">plain TS · no <code>ssr</code></span></td><td>none: it has no cargo</td><td class="page"></td><td class="fetched"></td><td class="state">waiting</td></tr>
      </tbody>
    </table>
  </section>

  <script>
    // Per app: its embedded cargo script, the cargo requests its code made (cargo-data.js, sail dev's run module),
    // and its island's state once mounted (hydrated: the server's HTML kept)
    const rows = new Map([...document.querySelectorAll('#inspector tr')].map((tr) => [tr.dataset.app, tr]))
    const embedded = (app) => {
      const script = document.querySelector(`script[type="application/json"][data-mariner="cargo"][data-app="${app}"]`)
      return script ? JSON.stringify(JSON.parse(script.textContent), null, 2) : null
    }
    const fetched = (app) =>
      performance
        .getEntriesByType('resource')
        .map((entry) => decodeURIComponent(entry.name))
        .filter((url) => (url.includes('mariner-cargo') && url.includes(`/${app}&`)) || url.includes(`/${app}/cargo-data.js`))
    const show = () => {
      for (const [app, tr] of rows) {
        const text = embedded(app)
        const page = tr.querySelector('.page')
        if (text === null) page.textContent = 'no cargo script'
        else if (!page.querySelector('details')) {
          page.innerHTML = '<details><summary></summary><pre></pre></details>'
          page.querySelector('summary').textContent = `a cargo script, ${text.length} characters of JSON`
          page.querySelector('pre').textContent = text
          page.querySelector('details').open = app === 'buoy'
        }
        const urls = fetched(app)
        tr.querySelector('.fetched').textContent = urls.length
          ? urls.map((url) => (url.includes('cargo-data.js') ? 'cargo-data.js' : 'its run module (sail dev)')).join(', ')
          : 'nothing'
      }
    }
    document.addEventListener('mariner-island:mount', (event) => {
      const tr = rows.get(event.target.getAttribute('name'))
      if (tr) tr.querySelector('.state').textContent = event.detail?.hydrated ? 'hydrated: the server HTML kept' : 'mounted in the browser'
      setTimeout(show, 50)
    })
    document.addEventListener('mariner-island:error', (event) => {
      const tr = rows.get(event.target.getAttribute('name'))
      if (tr) tr.querySelector('.state').textContent = `error (${event.detail?.phase}): ${event.detail?.error?.message ?? ''}`
    })
    addEventListener('DOMContentLoaded', show)
    addEventListener('load', show)
  </script>
</body>
</html>
