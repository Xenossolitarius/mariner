<?php

declare(strict_types=1);

namespace Mariner\Laravel;

use Illuminate\Http\Request;
use Illuminate\Support\Facades\Log;
use InvalidArgumentException;
use Mariner\Laravel\Html\Edits;
use Mariner\Laravel\Html\Island;
use Mariner\Laravel\Html\Page;
use Symfony\Component\HttpFoundation\Cookie;
use Throwable;

/**
 * One streamed page as it is sent (`PageStreamer` prepares it before the first byte). The top of the page up to its
 * `</head>` first; the calls' start lines (each app's stylesheet and module, before any render) there, waited for at
 * most `mariner.stream_head_wait`, else written where the stream is when they come. Then, in any order, the rest of
 * the page up to its last `</body>` with `stream` islands and each app line's `markup` as it arrives; in order, the
 * page in segments, each island written in its place (its app's head part before its first island, the result's
 * attributes and HTML or its fallback, a bare `<mariner-swap hidden>`) once its app's line came or its call ended;
 * an island whose HTML comes in parts (React's Suspense parts: the call says `inOrder`) gets its rest lines after
 * it as they come, and what follows it waits for its last.
 * Then the rest of the page, whatever the calls did. The cargo scripts of the apps given cargo (`Mariner::cargo()`)
 * that no line brought: with the start lines for an app with no island sent, else before the last `</body>`.
 *
 * @internal
 */
final class StreamedPage
{
    private const ATTRIBUTE = '/^[a-z][a-z0-9-]*$/';

    /**
     * The marker after an app's head part and after each island, with which the island runtime swaps it in or begins
     * it (`SWAP_MARKER` in mariner-fe's `render/page.ts`). `hidden`: no box in the page's layout (a grid or flex
     * container of islands) before the runtime runs or without JavaScript; the runtime removes it once done
     */
    public const SWAP_MARKER = '<mariner-swap hidden></mariner-swap>';

    private const ESCAPE = ENT_QUOTES | ENT_SUBSTITUTE | ENT_HTML5;

    /** How much of the page is written */
    private int $written = 0;

    /** The start lines are written (or no longer waited for) */
    private bool $headDone = false;

    private float $headDeadline = INF;

    /** @var array<int, string> each call's start line's head, until written */
    private array $starts = [];

    /** @var list<string> any order: results that came before the body was written */
    private array $held = [];

    /** @var array<string, array<string, mixed>> in order: each app's line */
    private array $lines = [];

    /** @var array<int, true> the calls that ended */
    private array $ended = [];

    /** In order: the next island to write */
    private int $next = 0;

    /** In order: the island written whose HTML's rest is still coming (React's Suspense parts), what follows held */
    private ?int $open = null;

    /** @var array<string, list<string>> in order: each island's rest pieces not written yet, by its id */
    private array $rests = [];

    /** @var array<string, true> in order: the islands whose rest ended, by id */
    private array $restEnded = [];

    /** No more lines will come */
    private bool $over = false;

    /** @var array<string, true> */
    private array $arrived = [];

    /** @var list<string> */
    private array $failed = [];

    /** @var list<string> */
    private array $redirected = [];

    /** The page view (its cargo, the scripts it lacks) and the page's nonce, once sending */
    private ?PageView $view = null;

    private ?string $nonce = null;

    /**
     * @param list<Island> $islands the islands sent, in page order
     * @param list<array{app: string, props?: \stdClass, id: string}> $asked what is sent for each
     * @param list<Edits> $own in order: each island's own edits (an `id` assigned)
     * @param list<list<int>> $calls the islands of each call
     * @param int $headAt where the start lines go (before `</head>`)
     * @param int $split any order: where the results go (the last `</body>`)
     */
    public function __construct(
        private readonly string $order,
        private readonly Page $page,
        private readonly Edits $edits,
        private readonly array $islands,
        private readonly array $asked,
        private readonly array $own,
        private readonly array $calls,
        private readonly int $headAt,
        private readonly int $split,
        private readonly StreamOutput $output,
        private readonly PageRenderer $renderer,
    ) {
    }

    /** Writes the page: its top, the calls' parts as they arrive, the rest */
    public function send(
        RenderClient $client,
        PageView $view,
        Request $request,
        ?string $base,
        ?string $seed,
        string|array|null $context,
    ): void {
        $this->view = $view;
        $this->nonce = $client->nonce();
        $this->writeTo($this->headAt);
        $this->headDeadline = microtime(true) + $client->headWait();
        $ends = [];
        try {
            $this->headReady();
            if ($this->calls !== []) {
                $ends = $client->streamCalls(
                    array_map(fn (array $call): array =>
                        array_map(fn (int $i): array => $this->asked[$i], $call), $this->calls),
                    $request,
                    $context,
                    $base,
                    $seed,
                    line: fn (int $call, array $line) => $this->line($call, $line),
                    ended: fn (int $call, array|RenderFailed $end) => $this->end($call),
                    tick: fn () => $this->tick(),
                    cargo: $view->cargo(),
                    inOrder: $this->order === PageStreamer::IN_ORDER,
                );
            }
        } catch (RenderFailed $failure) {
            $ends = array_fill(0, count($this->calls), $failure);
        } catch (Throwable $error) {
            Log::error('Mariner: streaming the islands failed, those without a result mount in the browser: '
                . $error->getMessage());
        }
        $this->over = true;
        $this->finish();
        $this->log($ends, $client, $view, $seed);
    }

    /**
     * A call's start, app or rest line
     *
     * @param array<string, mixed> $line
     */
    private function line(int $call, array $line): void
    {
        if ($line['type'] === 'rest') {
            // In order: a piece of an island's HTML after its shell, written after it; its last lets the page go on
            if ($this->order === PageStreamer::IN_ORDER) {
                $id = $line['id'];
                if ($line['html'] !== '') {
                    $this->rests[$id][] = $line['html'];
                }
                if (($line['last'] ?? false) === true) {
                    $this->restEnded[$id] = true;
                }
                if (is_string($line['error'] ?? null)) {
                    $this->failed[] = "{$line['app']}: {$line['error']}";
                }
                $this->advance();
            }

            return;
        }
        if ($line['type'] === 'start') {
            if ($this->headDone) {
                // Late: where the stream is
                $this->output->write($line['head']);
            } else {
                $this->starts[$call] = $line['head'];
                $this->headReady();
            }

            return;
        }
        if (!$this->headDone && !isset($this->starts[$call])) {
            // A service without start lines: nothing early from this call
            $this->starts[$call] = '';
            $this->headReady();
        }
        $app = $line['app'];
        $this->arrived[$app] = true;
        $this->view?->noteEmbedded($line['head']);
        foreach ($line['islands'] as $island) {
            if (!is_array($island)) {
                continue;
            }
            if (is_string($island['redirect'] ?? null)) {
                $this->redirected[] = "{$app} to {$island['redirect']}";
            } elseif (is_string($island['error'] ?? null)) {
                $this->failed[] = "{$app}: {$island['error']}";
            }
        }
        if ($this->order === PageStreamer::IN_ORDER) {
            $this->lines[$app] = $line;
            $this->advance();
        } elseif ($this->headDone) {
            $this->output->write($line['markup']);
        } else {
            $this->held[] = $line['markup'];
        }
    }

    /** A call ended: no start line is waited for from it, and in order its islands without a line are written */
    private function end(int $call): void
    {
        $this->ended[$call] = true;
        $this->starts[$call] ??= '';
        $this->headReady();
        $this->advance();
    }

    private function tick(): void
    {
        if (!$this->headDone && microtime(true) >= $this->headDeadline) {
            $this->writeHead();
        }
    }

    /** Writes the start lines once every call gave its own */
    private function headReady(): void
    {
        if (!$this->headDone && count($this->starts) === count($this->calls)) {
            $this->writeHead();
        }
    }

    /**
     * The start lines that came, in the calls' order (one call's head), and the cargo scripts of the apps given cargo
     * that no call has islands of; then the page goes on
     */
    private function writeHead(): void
    {
        $this->headDone = true;
        ksort($this->starts);
        $sent = array_values(array_unique(array_column($this->asked, 'app')));
        $alone = array_values(array_diff(array_map('strval', array_keys($this->view?->cargo() ?? [])), $sent));
        $this->output->write(implode("\n", array_filter($this->starts, fn (string $head): bool => $head !== ''))
            . ($alone === [] ? '' : (string) $this->view?->cargoScripts($alone, $this->nonce)));
        if ($this->order === PageStreamer::IN_ORDER) {
            $this->writeTo($this->islands === [] ? $this->headAt : $this->islands[0]->tag->start);
            $this->advance();

            return;
        }
        $this->writeTo($this->split);
        foreach ($this->held as $markup) {
            $this->output->write($markup);
        }
        $this->held = [];
    }

    /**
     * In order: each island whose line came (or whose call ended) written in its place, up to the first still waited;
     * an island whose HTML comes in parts, its pieces after it as they come, what follows it once its last came (or
     * its call ended)
     */
    private function advance(): void
    {
        if ($this->order !== PageStreamer::IN_ORDER || !$this->headDone) {
            return;
        }
        while ($this->next < count($this->islands)) {
            $i = $this->next;
            $call = $this->callOf($i);
            if ($this->open !== $i) {
                $app = $this->asked[$i]['app'];
                if (!$this->over && !isset($this->lines[$app]) && !isset($this->ended[$call])) {
                    return;
                }
                $island = $this->islands[$i];
                $this->writeTo($island->tag->start);
                $this->output->write($this->islandMarkup($i));
                $this->written = $island->end;
                $result = $this->resultOf($i);
                if (($result['rest'] ?? false) === true && is_string($result['html'] ?? null)) {
                    $this->open = $i;
                }
            }
            if ($this->open === $i) {
                $id = $this->asked[$i]['id'];
                foreach ($this->rests[$id] ?? [] as $piece) {
                    $this->output->write($piece);
                }
                $this->rests[$id] = [];
                if (!$this->over && !isset($this->restEnded[$id]) && !isset($this->ended[$call])) {
                    return;
                }
                $this->open = null;
            }
            $this->next++;
        }
    }

    /**
     * In order: an island's result in its app's line, if it came
     *
     * @return array<string, mixed>|null
     */
    private function resultOf(int $i): ?array
    {
        foreach ($this->lines[$this->asked[$i]['app']]['islands'] ?? [] as $one) {
            if (is_array($one) && ($one['id'] ?? null) === $this->asked[$i]['id']) {
                return $one;
            }
        }

        return null;
    }

    /**
     * The rest of the page: the head if never written, in order the islands left (their fallbacks), the cargo scripts
     * no line brought (an app's call failed, or the service refused its cargo) before the last `</body>`, the end
     */
    private function finish(): void
    {
        if (!$this->headDone) {
            $this->writeHead();
        }
        $this->advance();
        $scripts = $this->view?->cargoScripts(null, $this->nonce) ?? '';
        if ($scripts !== '') {
            $this->writeTo($this->split);
            $this->output->write($scripts);
        }
        $this->writeTo(strlen($this->page->html));
    }

    /**
     * In order, one island in its place: its app's head part before its first island (a result template the island
     * runtime moves into `<head>`), the island with its result's attributes (theirs win) and HTML, or its fallback
     * without `ssr` (a render failed or timed out: the result's `src`; no line at all: none), then a bare marker that
     * begins it
     */
    private function islandMarkup(int $i): string
    {
        $island = $this->islands[$i];
        $app = $this->asked[$i]['app'];
        $line = $this->lines[$app] ?? null;
        $markup = '';
        if ($line !== null) {
            $head = $line['head'] ?? '';
            if ($head !== '' && $this->firstOf($app) === $i) {
                $markup .= '<template data-mariner-result="' . htmlspecialchars($app, self::ESCAPE, 'UTF-8') . '">'
                    . $head . '</template>' . self::SWAP_MARKER;
            }
        }
        $result = $this->resultOf($i);
        $html = is_string($result['html'] ?? null) ? $result['html'] : null;
        $attributes = self::attributes($result['attributes'] ?? []);
        if ($html === null) {
            // Nothing to hydrate: the app mounts over the fallback
            unset($attributes['ssr']);
        }
        $edits = $this->own[$i];
        $this->renderer->setAttributes($edits, $island->tag, $attributes, $this->page->html);
        if ($html !== null) {
            $edits->replace($island->tag->end, $island->contentEnd, $this->page->scriptMarkup($island) . $html);
        }

        return $markup . $edits->applyRange($this->page->html, $island->tag->start, $island->end) . self::SWAP_MARKER;
    }

    /**
     * A result's attributes that are a name and a string
     *
     * @return array<string, string>
     */
    private static function attributes(mixed $attributes): array
    {
        if (!is_array($attributes)) {
            return [];
        }

        return array_filter(
            $attributes,
            fn (mixed $value, int|string $name): bool =>
                is_string($name) && preg_match(self::ATTRIBUTE, $name) === 1 && is_string($value),
            ARRAY_FILTER_USE_BOTH,
        );
    }

    /** The page from where it is written to `$to`, with the page's edits */
    private function writeTo(int $to): void
    {
        if ($to <= $this->written) {
            return;
        }
        $this->output->write($this->edits->applyRange($this->page->html, $this->written, $to));
        $this->written = $to;
    }

    private function callOf(int $island): int
    {
        foreach ($this->calls as $call => $islands) {
            if (in_array($island, $islands, true)) {
                return $call;
            }
        }

        return 0;
    }

    private function firstOf(string $app): ?int
    {
        foreach ($this->asked as $i => $one) {
            if ($one['app'] === $app) {
                return $i;
            }
        }

        return null;
    }

    /**
     * What the calls ended with: the page view's contexts; logged, what failed, what could not render, what
     * redirected, and cookies the service set that the page cannot (its headers are gone)
     *
     * @param list<array<string, mixed>|RenderFailed> $ends
     */
    private function log(array $ends, RenderClient $client, PageView $view, ?string $seed): void
    {
        $contexts = [];
        $cookies = [];
        foreach ($ends as $i => $end) {
            if ($end instanceof RenderFailed) {
                $apps = array_values(array_unique(array_map(fn (int $k): string =>
                    $this->asked[$k]['app'], $this->calls[$i] ?? [])));
                $missing = array_values(array_filter($apps, fn (string $app): bool => !isset($this->arrived[$app])));
                Log::warning(
                    'Mariner: the render service failed'
                    . ($missing === [] ? '' : ', ' . implode(', ', $missing) . ' mount in the browser')
                    . ': ' . $end->getMessage(),
                    ['url' => $client->url(), 'apps' => $apps],
                );
                continue;
            }
            if (is_string($end['context'] ?? null) && $end['context'] !== '') {
                $contexts[] = $end['context'];
            }
            foreach ($end['cookies'] ?? [] as $value) {
                $cookies[] = $value;
            }
        }
        if ($contexts !== []) {
            $view->contexts = $contexts;
        }
        $unset = self::unsetCookies($cookies, $seed);
        if ($unset !== []) {
            Log::warning('Mariner: a streamed page cannot set the cookies the render service returned (its headers '
                . 'were sent): ' . implode(', ', $unset));
        }
        if ($this->failed !== []) {
            Log::warning('Mariner: islands the render service could not render, left to the browser: '
                . implode('; ', $this->failed));
        }
        if ($this->redirected !== []) {
            Log::info('Mariner: islands whose app redirected while rendering, left to the browser: '
                . implode('; ', $this->redirected));
        }
    }

    /**
     * The cookies the service returned other than the seed the page view drew (whose cookie went out with the
     * headers): their names
     *
     * @param list<string> $cookies Set-Cookie values
     *
     * @return list<string>
     */
    private static function unsetCookies(array $cookies, ?string $seed): array
    {
        $names = [];
        foreach ($cookies as $value) {
            try {
                $cookie = Cookie::fromString((string) $value);
            } catch (InvalidArgumentException) {
                continue;
            }
            if ($cookie->getName() === PageView::SEED_COOKIE && $seed !== null && $cookie->getValue() === $seed) {
                continue;
            }
            $names[$cookie->getName()] = true;
        }

        return array_keys($names);
    }
}
