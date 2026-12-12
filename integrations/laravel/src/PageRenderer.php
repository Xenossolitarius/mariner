<?php

declare(strict_types=1);

namespace Mariner\Laravel;

use Illuminate\Http\Request;
use Illuminate\Support\Facades\Log;
use Mariner\Laravel\Html\Edits;
use Mariner\Laravel\Html\Island;
use Mariner\Laravel\Html\Page;
use Mariner\Laravel\Html\Tag;
use UnexpectedValueException;

/**
 * Renders a page's `<mariner-island … ssr>` islands with one call to the render service, or one per microfrontend in
 * parallel (`mariner.calls` `app`): each island's HTML and attributes put in, the head parts before `</head>` in the
 * page's app order. An island its call cannot render loses `ssr`, so the browser mounts the app over the island's
 * fallback instead of hydrating it.
 */
final class PageRenderer
{
    public function __construct(
        private readonly RenderClient $client,
        private readonly PageView $view,
    ) {
    }

    /**
     * The page with its islands rendered; null when it has no `ssr` island to render (left as it is). With
     * `mariner.island_redirects`, an island whose app redirected makes the page view's `location()`: the response is
     * that redirect, not this page
     *
     * @param string|null $base the page base (null: `mariner.base`)
     */
    public function render(string $html, Request $request, ?string $base = null): ?string
    {
        if (stripos($html, '<mariner-island') === false) {
            return null;
        }
        $page = Page::parse($html);
        $islands = self::ssrIslands($page);
        if ($islands === []) {
            return null;
        }

        $edits = new Edits();
        [$sent, $asked] = $this->select($page, $islands, $edits);
        if ($sent === []) {
            return $edits->apply($html);
        }
        if (!$this->client->enabled()) {
            // No render service configured: the islands render in the browser
            foreach ($sent as $island) {
                $this->removeSsr($edits, $island->tag, $html);
            }

            return $edits->apply($html);
        }

        // One call for the page, or one per microfrontend in parallel (`mariner.calls`): the islands' indexes and
        // what their call returned
        $groups = [];
        foreach ($asked as $i => $one) {
            $groups[$one['app']][] = $i;
        }
        $groups = $this->client->callsPerApp() ? array_values($groups) : [array_keys($asked)];
        $seed = $this->view->seed($request);
        $cargo = $this->view->cargo();
        $calls = array_map(fn (array $indexes): array =>
            array_map(fn (int $i): array => $asked[$i], $indexes), $groups);
        try {
            $outcomes = count($calls) === 1
                ? [$this->outcome(fn (): RenderResult =>
                    $this->client->render($calls[0], $request, $this->view->context(), $base, $seed, $cargo))]
                : $this->client->renderEach($calls, $request, $this->view->context(), $base, $seed, $cargo);
        } catch (RenderFailed $failure) {
            $outcomes = array_fill(0, count($calls), $failure);
        }

        $results = [];
        $failed = [];
        $redirected = [];
        $targets = [];
        foreach ($groups as $call => $indexes) {
            $result = $outcomes[$call];
            if ($result instanceof RenderFailed) {
                $apps = array_values(array_unique(array_column($calls[$call], 'app')));
                Log::warning(count($groups) === 1
                    ? "Mariner: the render service failed, the page's islands render in the browser: "
                        . $result->getMessage()
                    : "Mariner: the render service failed for {$apps[0]}, its islands render in the browser: "
                        . $result->getMessage(), $this->client->target() + ['apps' => $apps]);
                foreach ($indexes as $i) {
                    $this->removeSsr($edits, $sent[$i]->tag, $html);
                }
                continue;
            }
            $results[] = $result;
            foreach ($indexes as $k => $i) {
                $island = $sent[$i];
                $answer = $result->islands[$k];
                $attributes = $answer->attributes;
                if ($answer->html === null) {
                    // Nothing to hydrate: the app mounts over the fallback
                    unset($attributes['ssr']);
                }
                $this->setAttributes($edits, $island->tag, $attributes, $html);
                if ($answer->html !== null) {
                    $edits->replace(
                        $island->tag->end,
                        $island->contentEnd,
                        $page->scriptMarkup($island) . $answer->html,
                    );
                }
                if ($answer->redirect !== null) {
                    // The app's router redirected: no failure, the browser renders the island and follows it
                    $redirected[] = "{$answer->app} to {$answer->redirect}";
                    $targets[$i] = $answer->redirect;
                } elseif ($answer->error !== null) {
                    $failed[] = "{$answer->app}: {$answer->error}";
                }
            }
        }
        $this->view->record(...$results);
        foreach ($results as $result) {
            $this->view->noteEmbedded($result->head);
        }
        if ($failed !== []) {
            Log::warning('Mariner: islands the render service could not render, left to the browser: '
                . implode('; ', $failed));
        }
        if ($this->client->islandRedirects()) {
            // The first island in page order with somewhere to go: the page's redirect
            ksort($targets);
            foreach ($targets as $target) {
                $this->view->redirect($target, $request);
            }
        }
        if ($redirected !== [] && $this->view->location() === null) {
            Log::info('Mariner: islands whose app redirected while rendering, left to the browser: '
                . implode('; ', $redirected));
        }
        // Each call's head part in the page's app order: as one call for the page gives it
        $head = implode("\n", array_filter(
            array_map(fn (RenderResult $result): string => $result->head, $results),
            fn (string $part): bool => $part !== '',
        ));
        if ($head !== '') {
            $edits->insert($page->headEnd ?? $page->bodyStart ?? $sent[0]->tag->start, $head);
        }

        return $edits->apply($html);
    }

    /**
     * The page with the cargo scripts it lacks before its `</head>` (else after `<body>`, else before its first island,
     * else at its start): one per app given cargo (`Mariner::cargo()`) whose script no answer's head brought; null
     * when it lacks none
     *
     * @param bool $toHeadEnd read the page only up to its `</head>` (the pipe's: nothing past it is needed)
     */
    public function embedCargo(string $html, bool $toHeadEnd = false): ?string
    {
        if ($this->view->cargo() === []) {
            return null;
        }
        $scripts = $this->view->cargoScripts(null, $this->client->nonce());
        if ($scripts === '') {
            return null;
        }
        $page = Page::parse($html, $toHeadEnd);
        $at = $page->headEnd ?? $page->bodyStart ?? ($page->islands[0] ?? null)?->tag->start ?? 0;

        return substr($html, 0, $at) . $scripts . substr($html, $at);
    }

    /**
     * The islands to send and what to send for each (`app`, `props`, `id`), in page order; an island without a name or
     * with props that are no JSON object loses `ssr` (logged), so the browser mounts it
     *
     * @param list<Island> $islands the page's `ssr` islands
     *
     * @return array{list<Island>, list<array{app: string, props?: \stdClass, id?: string}>}
     */
    public function select(Page $page, array $islands, Edits $edits): array
    {
        $sent = [];
        $asked = [];
        $skipped = [];
        foreach ($islands as $island) {
            $app = $island->app();
            try {
                if ($app === '') {
                    throw new UnexpectedValueException('it has no name');
                }
                $props = $page->props($island);
            } catch (UnexpectedValueException $problem) {
                $skipped[] = ($app === '' ? 'an island' : $app) . " ({$problem->getMessage()})";
                $this->removeSsr($edits, $island->tag, $page->html);
                continue;
            }
            $one = ['app' => $app];
            if ($props !== null) {
                $one['props'] = $props;
            }
            $id = $island->id();
            if ($id !== null && $id !== '') {
                $one['id'] = $id;
            }
            $sent[] = $island;
            $asked[] = $one;
        }
        if ($skipped !== []) {
            Log::warning('Mariner: islands left to the browser, not sent to the render service: '
                . implode('; ', $skipped));
        }

        return [$sent, $asked];
    }

    /**
     * The page's `ssr` islands the middleware renders (not those the inline helper rendered)
     *
     * @return list<Island>
     */
    public static function ssrIslands(Page $page): array
    {
        return array_values(array_filter(
            $page->islands,
            fn (Island $island): bool => $island->tag->has('ssr') && !$island->tag->has(IslandTag::RENDERED),
        ));
    }

    /**
     * A call's answer, or its failure
     *
     * @param callable(): RenderResult $call
     */
    private function outcome(callable $call): RenderResult|RenderFailed
    {
        try {
            return $call();
        } catch (RenderFailed $failure) {
            return $failure;
        }
    }

    /**
     * Sets the answer's attributes on the tag (in place of the same name, else before its `>`); `ssr` stays only when
     * the answer gives it (with HTML)
     *
     * @param array<string, string> $attributes
     */
    public function setAttributes(Edits $edits, Tag $tag, array $attributes, string $html): void
    {
        $added = '';
        foreach ($attributes as $name => $value) {
            $text = IslandTag::attribute($name, $value);
            $existing = $tag->attributes[$name] ?? null;
            if ($existing !== null) {
                $edits->replace($existing->start, $existing->end, $text);
            } else {
                $added .= ' ' . $text;
            }
        }
        if (!array_key_exists('ssr', $attributes)) {
            $this->removeSsr($edits, $tag, $html);
        }
        if ($added !== '') {
            $edits->insert($tag->close, $added);
        }
    }

    /** Removes a tag's `ssr` attribute and the space before it */
    public function removeSsr(Edits $edits, Tag $tag, string $html): void
    {
        $ssr = $tag->attributes['ssr'] ?? null;
        if ($ssr === null) {
            return;
        }
        $start = $ssr->start;
        while ($start > $tag->start && str_contains(" \t\n\f\r", $html[$start - 1])) {
            $start--;
        }
        $edits->replace($start, $ssr->end, '');
    }
}
