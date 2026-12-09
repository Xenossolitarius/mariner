<?php

// The preview's pages (`composer preview`): the playground's ssr fleet (tides, logbook, buoy) rendered by `sail dev`,
// buoy's cargo given here with Mariner::cargo() in place of its own cargo.js, and Harbor's promo, built without ssr, a
// client-only island beside them. `/` buffered, `/stream` streamed in any order, `/in-order` streamed in order;
// `?calls=app` one call per microfrontend, `?backend=0` buoy's own cargo, `?ssr=0` the islands without `ssr` (no render
// call: each app's browser code finds its cargo itself).
//
// Two ways to run it: Laravel calling `sail dev`'s render endpoint (MARINER_RENDER_URL, `sail dev` on 3100), or
// `sail dev --proxy http://localhost:8090 --rootBase mariner` in front of it (its `Mariner-Proxy` header: the
// middleware renders nothing, the page loads sail dev's scripts from the proxy's own origin under its root base,
// MARINER_PREVIEW_ROOT, default `/mariner`)

use Illuminate\Http\Request;
use Illuminate\Support\Facades\Route;
use Mariner\Laravel\Facades\Mariner;
use Mariner\Laravel\RenderClient;

$page = static function (Request $request, string $mode) {
    if ($request->query('calls') === 'app') {
        config(['mariner.calls' => 'app']);
    }

    $backend = $request->query('backend') !== '0';
    $ssr = $request->query('ssr') !== '0';
    $station = trim((string) $request->query('station')) ?: 'Laravel Harbour · Pier 7';
    $note = trim((string) $request->query('note')) ?: 'Calm <b>seas</b> & fair winds';

    if ($backend) {
        // buoy's BuoyCargo (playground/buoy/src/buoy.js), made by the backend: no cargo.js run for this page view
        Mariner::cargo('buoy', [
            'station' => $station,
            'readings' => [
                ['label' => 'Note', 'value' => $note],
                ['label' => 'From', 'value' => 'Laravel'],
                ['label' => 'PHP', 'value' => PHP_VERSION . ' · Laravel ' . app()->version()],
            ],
            'reported' => now()->utc()->format('H:i:s') . ' UTC',
            'run' => 'none: Laravel gave it',
        ]);
    }

    return view('mariner-preview', [
        'mode' => $mode,
        'backend' => $backend,
        'ssr' => $ssr,
        'station' => $station,
        'note' => $note,
        'calls' => config('mariner.calls'),
        'dev' => rtrim((string) env('MARINER_PREVIEW_DEV', 'http://localhost:3100'), '/'),
        // Mariner in front (`sail dev --proxy`): its scripts on the page's own origin, under its root base
        'proxied' => app(RenderClient::class)->proxied($request),
        'root' => rtrim('/' . trim((string) env('MARINER_PREVIEW_ROOT', 'mariner'), '/'), '/'),
        'front' => (string) $request->headers->get('X-Forwarded-Host', ''),
    ]);
};

Route::get('/', static fn (Request $request) => $page($request, 'buffered'))->middleware('mariner:buffered');
Route::get('/stream', static fn (Request $request) => $page($request, 'stream'))->middleware('mariner:stream');
Route::get('/in-order', static fn (Request $request) => $page($request, 'in-order'))->middleware('mariner:in-order');
