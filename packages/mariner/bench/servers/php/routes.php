<?php

// The bench's workbench routes (lib/php-stack.ts writes this file into its Testbench working path in the system's
// temp dir, the path below filled in): the package preview's own pages as `composer preview` serves them (`/`,
// `/stream`, `/in-order`; `?ssr=0` without a render call, `?calls=app` one call per app), then the bench's heavy page:
// the heavy apps' tables (ledger, Vue; roster, React) at the bench's fixed size (lib/pages.mjs HEAVY_ROWS, ROW_WORK),
// about 25 ms of render; then what a caller adds (the Laravel stack's integration test: its timed pages; the bench's
// scenarios add nothing). Nothing here is the user's preview: it exists only in the bench's temp dir

use Illuminate\Http\Request;
use Illuminate\Support\Facades\Route;

require '{{previewRoutes}}';

$heavy = static function (Request $request) {
    if ($request->query('calls') === 'app') {
        config(['mariner.calls' => 'app']);
    }

    return view('mariner-bench-heavy', [
        'ssr' => $request->query('ssr') !== '0',
        'rows' => (int) '{{rows}}',
        'work' => (int) '{{work}}',
    ]);
};

Route::get('/heavy', $heavy)->middleware('mariner:buffered');
Route::get('/heavy/stream', $heavy)->middleware('mariner:stream');
Route::get('/heavy/in-order', $heavy)->middleware('mariner:in-order');
{{extraRoutes}}
