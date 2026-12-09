<?php

declare(strict_types=1);

namespace Mariner\Laravel;

use Closure;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Log;
use Mariner\Laravel\Html\Edits;
use Mariner\Laravel\Html\Island;
use Mariner\Laravel\Html\Page;

/**
 * Streamed mode: the page goes out as its islands render, never waiting for all of them. First the page's top, up to
 * its `</head>`, then the calls' start lines there (each app's stylesheet and module, before any render; waited for at
 * most `mariner.stream_head_wait`). Then, in any order (`stream`), the rest up to `</body>` with each `ssr` island
 * turned into a `stream` island (its fallback showing, an `id` assigned where it has none) and each microfrontend's
 * result (the endpoint's NDJSON line's `markup`: a `<template data-mariner-result>` and `<mariner-swap hidden>`) as
 * its render finishes, which the island runtime swaps in and hydrates; an island whose result never comes (a failed
 * call, a timeout) stays a `stream` island, and the island runtime mounts it when the document ends. In order
 * (`in-order`), the page top to bottom, each island in its place once its microfrontend's line came, its HTML as the
 * parser meets it, then a bare `<mariner-swap hidden>` that begins it; a failed one with its fallback, without `ssr`.
 * Then the rest.
 */
final class PageStreamer
{
    /** Streamed in any order: the page at once with `stream` islands, the results before `</body>` as they arrive */
    public const ANY_ORDER = 'any-order';

    /** Streamed in order: the page top to bottom, each island in its place once its microfrontend's result came */
    public const IN_ORDER = 'in-order';

    public function __construct(
        private readonly RenderClient $client,
        private readonly PageView $view,
        private readonly PageRenderer $renderer,
    ) {
    }

    /**
     * What sends the page streamed, or null when it has no `ssr` island to render. The seed is drawn now, before the
     * first byte, for a visitor without one (the middleware sets its cookie).
     *
     * @param string|null $base the page base (null: `mariner.base`)
     * @param string $order `ANY_ORDER` or `IN_ORDER`
     *
     * @return (Closure(): void)|null
     */
    public function prepare(
        string $html,
        Request $request,
        ?string $base,
        StreamOutput $output,
        string $order = self::ANY_ORDER,
    ): ?Closure {
        if (stripos($html, '<mariner-island') === false) {
            return null;
        }
        $page = Page::parse($html);
        $islands = PageRenderer::ssrIslands($page);
        if ($islands === []) {
            return null;
        }

        $edits = new Edits();
        [$sent, $asked] = $this->renderer->select($page, $islands, $edits);
        [$sent, $asked, $own] = $this->streamIslands($page, $sent, $asked, $edits, $order);

        // Any order: the results before the last `</body>` (at the end when an island is past it)
        $split = $page->bodyEnd ?? strlen($html);
        foreach ($islands as $island) {
            if ($island->end > $split) {
                $split = strlen($html);
            }
        }
        // The start lines before `</head>`; without one, after `<body>`, else before the first island
        $headAt = min($page->headEnd ?? $page->bodyStart ?? $islands[0]->tag->start, $islands[0]->tag->start, $split);

        $groups = [];
        foreach ($asked as $i => $one) {
            $groups[$one['app']][] = $i;
        }
        $calls = $asked === [] ? [] : ($this->client->callsPerApp() ? array_values($groups) : [array_keys($asked)]);
        $seed = $this->view->seed($request);
        $context = $this->view->context();
        $streamed = new StreamedPage(
            $order === self::IN_ORDER ? self::IN_ORDER : self::ANY_ORDER,
            $page,
            $edits,
            $sent,
            $asked,
            $own,
            $calls,
            $headAt,
            $split,
            $output,
            $this->renderer,
        );

        return function () use ($streamed, $request, $base, $seed, $context): void {
            $streamed->send($this->client, $this->view, $request, $base, $seed, $context);
        };
    }

    /**
     * Gives the islands sent an `id` where they have none (`mariner-{n}`, not one the page has), in any order turning
     * them into `stream` islands (`ssr` replaced), in order into the island's own edits (its tag is written once its
     * result came); one whose `id` an earlier island has is left to the browser, as the service needs them unique
     *
     * @param list<Island> $sent
     * @param list<array{app: string, props?: \stdClass, id?: string}> $asked
     *
     * @return array{list<Island>, list<array{app: string, props?: \stdClass, id: string}>, list<Edits>}
     */
    private function streamIslands(Page $page, array $sent, array $asked, Edits $edits, string $order): array
    {
        $used = [];
        $kept = [];
        $keptAsked = [];
        $own = [];
        $duplicates = [];
        $n = 0;
        foreach ($sent as $i => $island) {
            $id = $asked[$i]['id'] ?? null;
            if ($id !== null && isset($used[$id])) {
                $duplicates[] = "{$asked[$i]['app']} (its id {$id} is another island's)";
                $this->renderer->removeSsr($edits, $island->tag, $page->html);
                continue;
            }
            $mine = $order === self::IN_ORDER ? new Edits() : $edits;
            if ($order !== self::IN_ORDER) {
                $ssr = $island->tag->attributes['ssr'];
                $edits->replace($ssr->start, $ssr->end, 'stream');
            }
            if ($id === null) {
                do {
                    $id = 'mariner-' . ++$n;
                } while (isset($page->ids[$id]) || isset($used[$id]));
                $mine->insert($island->tag->close, ' ' . IslandTag::attribute('id', $id));
                $asked[$i]['id'] = $id;
            }
            $used[$id] = true;
            $kept[] = $island;
            $keptAsked[] = $asked[$i];
            $own[] = $mine;
        }
        if ($duplicates !== []) {
            Log::warning('Mariner: islands left to the browser, a streamed page needs unique ids: '
                . implode('; ', $duplicates));
        }

        return [$kept, $keptAsked, $order === self::IN_ORDER ? $own : []];
    }
}
