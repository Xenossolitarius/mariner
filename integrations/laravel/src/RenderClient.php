<?php

declare(strict_types=1);

namespace Mariner\Laravel;

use GuzzleHttp\Handler\CurlMultiHandler;
use GuzzleHttp\Promise;
use GuzzleHttp\TransferStats;
use GuzzleHttp\Utils;
use Illuminate\Contracts\Config\Repository;
use Illuminate\Http\Client\ConnectionException;
use Illuminate\Http\Client\PendingRequest;
use Illuminate\Http\Client\Pool;
use Illuminate\Http\Client\Response;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Vite;
use Illuminate\Support\Str;
use Psr\Http\Message\ResponseInterface;
use stdClass;
use Throwable;

/**
 * Calls Mariner's render service (`POST {rootBase}/_mariner/render`, `sail serve --render`) with the islands of one
 * page view and the page's request as the backend got it: one call, or one per microfrontend in parallel.
 */
final class RenderClient
{
    public const USER_AGENT = 'mariner-fe/laravel';

    /** The request header Mariner sends when it stands in front of the site (`sail serve --proxy`) */
    public const PROXY_HEADER = 'Mariner-Proxy';

    /** The answer's header telling Mariner in front how to send the page (`buffered`, `in-order`, `any-order`) */
    public const STREAM_HEADER = 'Mariner-Stream';

    /** The answer's header telling Mariner in front the page's Helm base */
    public const BASE_HEADER = 'Mariner-Base';

    /** The answer's header telling Mariner in front to answer an island's redirect as the page's (`1`) */
    public const REDIRECTS_HEADER = 'Mariner-Island-Redirects';

    /** The form that calls the render endpoint, the package placing the islands itself (`mariner.form`, the default) */
    public const FORM_RENDER = 'render';

    /** The form that sends the page through the page endpoint's pipe (`POST {rootBase}/_mariner/page`) */
    public const FORM_PIPE = 'pipe';

    /** A piped call's header naming the visitor's URL */
    public const URL_HEADER = 'Mariner-Url';

    /** A piped call's headers carrying the page's own `Cache-Control`, `Content-Security-Policy` and `Vary` */
    public const PAGE_HEADER_PREFIX = 'Mariner-Page-';

    /** A piped answer's header naming the islands that did not render, `[{ app, id?, error }]` as JSON */
    public const ISLAND_ERRORS_HEADER = 'Mariner-Island-Errors';

    /** A buffered piped answer's header naming where an island redirected while it rendered */
    public const ISLAND_REDIRECT_HEADER = 'Mariner-Island-Redirect';

    /**
     * A piped call's own headers, never the visitor's (the page endpoint's `CALL_HEADERS`): a forwarded header of one
     * of these names is left out, as is every `mariner-*` header but `mariner-release`
     */
    private const CALL_HEADERS = [
        'accept', 'accept-encoding', 'authorization', 'connection', 'content-length', 'content-type', 'expect', 'host',
        'keep-alive', 'proxy-authorization', 'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade',
    ];

    /**
     * The render endpoint's streamed answer: a start line (the early head), one JSON line per microfrontend as it
     * finishes, then an end line
     */
    public const NDJSON = 'application/x-ndjson';

    /** Seconds a streamed page's loop waits at most for the calls before it looks at the time again */
    public const POLL = 0.02;

    /**
     * Seconds a kept connection to the service may have been idle and still be reused: under the time `sail serve`
     * keeps an idle connection open (Node's keepAliveTimeout, 5 s, and its 1 s buffer), so a call never goes out on a
     * connection the server is closing, nor on one a load balancer in between dropped long ago
     */
    public const MAX_IDLE = 4;

    /**
     * Seconds a kept connection is reused at most, however busy: a PHP-FPM child then connects again, so a load
     * balancer in front of several instances of the service (a TCP one balances connections, not calls) spreads the
     * children again, a new instance among them
     */
    public const MAX_LIFETIME = 60;

    /** What one persistent curl share holds across requests: the connections, the DNS cache, the TLS sessions */
    private const SHARED = [CURL_LOCK_DATA_CONNECT, CURL_LOCK_DATA_DNS, CURL_LOCK_DATA_SSL_SESSION];

    public function __construct(private readonly Repository $config)
    {
    }

    /**
     * Whether Mariner renders this page itself, standing in front of the site (`sail serve --proxy`): the request
     * carries its `Mariner-Proxy` header, or `mariner.proxy` (`MARINER_PROXY`) is on
     */
    public function proxied(Request $request): bool
    {
        if (trim((string) $request->headers->get(self::PROXY_HEADER)) !== '') {
            return true;
        }

        return filter_var($this->config->get('mariner.proxy', false), FILTER_VALIDATE_BOOL);
    }

    /** The page base the config gives (`mariner.base`), as written; `''` for none */
    public function configuredBase(): string
    {
        return trim((string) ($this->config->get('mariner.base') ?? ''));
    }

    /** Whether an island's redirect is the page's (`mariner.island_redirects`) */
    public function islandRedirects(): bool
    {
        return filter_var($this->config->get('mariner.island_redirects', false), FILTER_VALIDATE_BOOL);
    }

    /** Whether a render service is configured (`MARINER_RENDER_URL`) */
    public function enabled(): bool
    {
        return $this->url() !== '';
    }

    /** Whether a page view's islands go in one call per microfrontend (`mariner.calls` `app`), else one per page */
    public function callsPerApp(): bool
    {
        return strtolower(trim((string) $this->config->get('mariner.calls', 'page'))) === 'app';
    }

    /**
     * How pages stream by default (`mariner.stream`; a route's `mariner:stream`, `mariner:in-order` or
     * `mariner:buffered` wins): `PageStreamer::ANY_ORDER` (true), `PageStreamer::IN_ORDER` (`in-order`), or null
     * (buffered)
     */
    public function streamOrder(): ?string
    {
        $value = $this->config->get('mariner.stream', false);
        $text = is_string($value) ? strtolower(trim($value)) : null;
        if ($text === PageStreamer::IN_ORDER) {
            return PageStreamer::IN_ORDER;
        }
        if ($text === PageStreamer::ANY_ORDER || $text === 'stream') {
            return PageStreamer::ANY_ORDER;
        }

        return filter_var($value, FILTER_VALIDATE_BOOL) ? PageStreamer::ANY_ORDER : null;
    }

    /**
     * Seconds a streamed page waits, its `<head>` flushed, for the calls' start lines (each app's stylesheet and
     * module), to write them before `</head>` (`mariner.stream_head_wait`)
     */
    public function headWait(): float
    {
        return max(0.0, (float) $this->config->get('mariner.stream_head_wait', 1));
    }

    public function url(): string
    {
        return trim((string) $this->config->get('mariner.url', ''));
    }

    /**
     * The Unix domain socket the calls connect to in place of the URL's host and port (`mariner.socket`,
     * `MARINER_RENDER_SOCKET`; `sail serve --render --socket <path>`); `''` for none: TCP, at the URL
     */
    public function socket(): string
    {
        return trim((string) ($this->config->get('mariner.socket') ?? ''));
    }

    /**
     * Where the calls go, for the log: the URL (the render endpoint's, or with `$page` the page endpoint's) and the
     * socket when one is set
     *
     * @return array{url: string, socket?: string}
     */
    public function target(bool $page = false): array
    {
        $socket = $this->socket();

        return ['url' => $page ? $this->pageUrl() : $this->url()] + ($socket === '' ? [] : ['socket' => $socket]);
    }

    /**
     * The URL a call is sent to: the configured one, but plain `http` over a socket (Mariner's socket has no TLS: an
     * `https` URL there keeps its host and path)
     */
    private function callUrl(string $url): string
    {
        return $this->socket() !== '' && str_starts_with(strtolower($url), 'https://')
            ? 'http://' . substr($url, strlen('https://'))
            : $url;
    }

    /**
     * The form the middleware uses (`mariner.form`, `MARINER_PAGE_FORM`): `FORM_PIPE` (`pipe`) or `FORM_RENDER`
     * (`render`, the default); another value is `render`, with one warning in the process
     */
    public function form(): string
    {
        static $warned = false;
        $value = strtolower(trim((string) ($this->config->get('mariner.form') ?? '')));
        if ($value === self::FORM_PIPE) {
            return self::FORM_PIPE;
        }
        if ($value !== '' && $value !== self::FORM_RENDER && !$warned) {
            $warned = true;
            Log::warning("Mariner: mariner.form (MARINER_PAGE_FORM) is pipe or render, not {$value}: render it is");
        }

        return self::FORM_RENDER;
    }

    /** The page endpoint's URL: the render service's with its last `/render` made `/page`; `''` for none */
    public function pageUrl(): string
    {
        $url = rtrim($this->url(), '/');

        return str_ends_with($url, '/render') ? substr($url, 0, -strlen('render')) . 'page' : '';
    }

    /**
     * Starts a call through the page endpoint's pipe (`POST {rootBase}/_mariner/page`, `Content-Type: text/html`): the
     * page's bytes as the body; the visitor's URL (`Mariner-Url`), the forwarded headers and cookies as headers of
     * their own (an empty `User-Agent` when none goes along: Guzzle's would be taken for the visitor's), the page's own
     * headers the answer depends on (`Mariner-Page-*`), the base and the mode. On the client's own `CurlMultiHandler`
     * (Laravel's fakes answer it too), its body into a `php://temp` sink the answer reads as it arrives; no total
     * timeout on the transfer: `PipedAnswer::first()` holds the timeout until the answer's first byte.
     *
     * @param array<string, string> $pageHeaders the page's `cache-control`, `content-security-policy` and `vary`
     * @param string|null $base the page base (null: `mariner.base`; `''`: none)
     * @param string|null $stream `PageStreamer::ANY_ORDER`, `PageStreamer::IN_ORDER`, or null (buffered)
     *
     * @throws RenderFailed for a URL that does not end with `/render`, or a page base that is no path (no call made)
     */
    public function pipe(
        string $page,
        Request $request,
        array $pageHeaders,
        ?string $base,
        ?string $stream,
    ): PipedAnswer {
        $url = $this->pageUrl();
        if ($url === '') {
            throw new RenderFailed('MARINER_RENDER_URL does not end with /render: no page endpoint to call');
        }
        $headers = [];
        foreach ((array) $this->requestInfo($request)['headers'] as $name => $value) {
            $mariner = str_starts_with($name, 'mariner-') && $name !== 'mariner-release';
            if (!$mariner && !in_array($name, self::CALL_HEADERS, true)) {
                $headers[$name] = $value;
            }
        }
        $headers['user-agent'] ??= '';
        foreach ($pageHeaders as $name => $value) {
            $headers[self::PAGE_HEADER_PREFIX . $name] = $value;
        }
        $headers[self::URL_HEADER] = $request->fullUrl();
        $base = $this->base($base);
        if ($base !== null) {
            $headers[self::BASE_HEADER] = $base;
        }
        if ($stream !== null) {
            $headers[self::STREAM_HEADER] = $stream;
        }

        $timeout = $this->timeout();
        $handler = function_exists('curl_multi_exec') ? new CurlMultiHandler(['select_timeout' => self::POLL]) : null;
        $sink = fopen('php://temp', 'w+b');
        if ($sink === false) {
            throw new RenderFailed('no temporary stream for the call');
        }
        $answer = new PipedAnswer($sink, $handler, $timeout);
        $options = [
            'connect_timeout' => $timeout,
            // The first byte's deadline is the answer's (PipedAnswer::first()); after it the page takes as long as it
            // takes. Without curl's multi handle the call is waited for whole, within the timeout
            'timeout' => $handler === null ? $timeout : 0,
            'sink' => $sink,
            'on_headers' => fn (ResponseInterface $response) => $answer->headers($response),
            'on_stats' => fn (TransferStats $stats) => $answer->stats($stats),
            // A redirect would write a second body into the sink
            'allow_redirects' => false,
            // No `Expect: 100-Continue` round trip for a page past 1 MB
            'expect' => false,
        ];
        $curl = $this->curlOptions();
        if ($curl !== []) {
            $options['curl'] = $curl;
        }
        try {
            $pending = Http::createPendingRequest()
                ->withOptions($options)
                ->withHeaders($headers)
                ->accept('text/html')
                ->withBody($page, 'text/html; charset=utf-8');
            if ($handler !== null) {
                $pending = $pending->setHandler($handler);
            }
            $secret = (string) $this->config->get('mariner.secret', '');
            if ($secret !== '') {
                $pending = $pending->withToken($secret);
            }
            $promise = $pending->async()->post($this->callUrl($url));
            // Laravel 13's lazy promise starts the transfer when built
            if (method_exists($promise, 'buildPromise')) {
                $promise = $promise->buildPromise();
            }
            $answer->start($promise);
        } catch (Throwable $error) {
            $answer->fail($error);
        }

        return $answer;
    }

    /**
     * Whether the calls reuse their connections to the service across requests (`mariner.reuse_connections`, on by
     * default): PHP 8.5's persistent curl share, which a PHP-FPM child (or a worker of any server that keeps its
     * processes) keeps for as long as it lives. Without it, PHP before 8.5 or switched off, each call opens a
     * connection of its own.
     */
    public function reusesConnections(): bool
    {
        return function_exists('curl_share_init_persistent')
            && filter_var($this->config->get('mariner.reuse_connections', true), FILTER_VALIDATE_BOOL);
    }

    /**
     * The curl options that make a call reuse the process's connections to the service: the persistent share (one per
     * process: the same options give the same share), how long a kept connection may have been idle and how long it
     * is kept at most. None when reusing is off or not available (the share refused: a libcurl without a shared
     * connection cache).
     *
     * @return array<int, mixed>
     */
    private function connectionOptions(): array
    {
        if (!$this->reusesConnections()) {
            return [];
        }
        try {
            $share = curl_share_init_persistent(self::SHARED);
        } catch (Throwable) {
            return [];
        }

        return [
            CURLOPT_SHARE => $share,
            CURLOPT_MAXAGE_CONN => self::MAX_IDLE,
            CURLOPT_MAXLIFETIME_CONN => self::MAX_LIFETIME,
        ];
    }

    /**
     * Every call's curl options: the process's kept connections (connectionOptions) and, with `mariner.socket`, the
     * Unix domain socket it connects to (`CURLOPT_UNIX_SOCKET_PATH`: no DNS, no TCP, no proxy, which libcurl never
     * uses for a socket; the kept connections are a socket's own, never a TCP one's)
     *
     * @return array<int, mixed>
     */
    private function curlOptions(): array
    {
        $curl = $this->connectionOptions();
        $socket = $this->socket();
        if ($socket !== '') {
            $curl[CURLOPT_UNIX_SOCKET_PATH] = $socket;
        }

        return $curl;
    }

    /**
     * @param list<array{app: string, props?: stdClass, id?: string}> $islands
     * @param string|list<string>|null $context the tokens the page view's earlier calls returned
     * @param string|null $base the page base (null: `mariner.base`; `''`: none)
     * @param string|null $seed the canary seed drawn for a visitor without one (the same in every call of the view)
     * @param array<string, mixed> $cargo each app's cargo the backend gives (`Mariner::cargo()`): the call sends the
     *     islands' apps' own
     *
     * @throws RenderFailed
     */
    public function render(
        array $islands,
        Request $request,
        string|array|null $context = null,
        ?string $base = null,
        ?string $seed = null,
        array $cargo = [],
    ): RenderResult {
        $body = $this->body($islands, $request, $context, $base, $seed, $cargo);
        try {
            $response = $this->configure(Http::createPendingRequest())->post($this->callUrl($this->url()), $body);
        } catch (Throwable $error) {
            $response = $error;
        }

        return $this->result($response, $islands);
    }

    /**
     * One call per list of islands, in parallel (`Http::pool()`): what each returned, or its failure, in the same
     * order. A failure fails only its own call.
     *
     * @param list<list<array{app: string, props?: stdClass, id?: string}>> $calls
     * @param string|list<string>|null $context
     * @param array<string, mixed> $cargo each app's cargo: each call sends its own islands' apps'
     *
     * @return list<RenderResult|RenderFailed>
     *
     * @throws RenderFailed for a page base that is no path (no call made)
     */
    public function renderEach(
        array $calls,
        Request $request,
        string|array|null $context = null,
        ?string $base = null,
        ?string $seed = null,
        array $cargo = [],
    ): array {
        $bodies = array_map(fn (array $islands): array =>
            $this->body($islands, $request, $context, $base, $seed, $cargo), $calls);
        $failed = null;
        try {
            $responses = Http::pool(function (Pool $pool) use ($bodies): void {
                foreach ($bodies as $i => $body) {
                    $this->configure($pool->as("call-{$i}"))->post($this->callUrl($this->url()), $body);
                }
            });
        } catch (Throwable $error) {
            $responses = [];
            $failed = $error;
        }

        $results = [];
        foreach ($calls as $i => $islands) {
            try {
                $results[] = $this->result($responses["call-{$i}"] ?? $failed ?? null, $islands);
            } catch (RenderFailed $failure) {
                $results[] = $failure;
            }
        }

        return $results;
    }

    /**
     * Streamed calls (`Accept: application/x-ndjson`), one per list of islands, sent at once and read together as
     * their lines arrive: on a curl multi handle this method ticks itself, so `$tick` runs at least every
     * `POLL` seconds (a deadline of the caller's, the early head's wait), whatever the calls do. A call's lines are
     * read as they arrive once its headers said a stream; with Laravel's fakes, whose body is all there at once, when
     * it settles.
     *
     * @param list<list<array{app: string, props?: stdClass, id?: string}>> $calls each island with an `id`
     * @param string|list<string>|null $context
     * @param callable(int, array<string, mixed>): void $line each call's start line (`head`), app lines (`app`,
     *     `islands`, `head`, `markup`) and, in order, rest lines as they arrive, with the call's index
     * @param (callable(int, array<string, mixed>|RenderFailed): void)|null $ended a call's end line, or its failure
     *     (it failed, its answer is no stream, it ended without its end line or ran past the timeout), once
     * @param (callable(): void)|null $tick after each turn of the loop
     * @param array<string, mixed> $cargo each app's cargo: each call sends its own islands' apps'
     * @param bool $inOrder the page is written in order (`inOrder`): an island's HTML may come in parts, its rest
     *     lines (`rest`: `app`, `id`, `html`, `last`, `error`) after its app's line
     *
     * @return list<array<string, mixed>|RenderFailed> each call's end line, or its failure, in the calls' order
     *
     * @throws RenderFailed for a page base that is no path (no call made)
     */
    public function streamCalls(
        array $calls,
        Request $request,
        string|array|null $context,
        ?string $base,
        ?string $seed,
        callable $line,
        ?callable $ended = null,
        ?callable $tick = null,
        array $cargo = [],
        bool $inOrder = false,
    ): array {
        $bodies = array_map(fn (array $islands): array =>
            $this->body($islands, $request, $context, $base, $seed, $cargo, $inOrder), $calls);
        $handler = function_exists('curl_multi_exec')
            ? new CurlMultiHandler(['select_timeout' => self::POLL])
            : Utils::chooseHandler();
        $started = microtime(true);
        $states = [];
        foreach ($bodies as $i => $body) {
            $sink = fopen('php://temp', 'w+b');
            if ($sink === false) {
                throw new RenderFailed('no temporary stream for the calls');
            }
            $states[$i] = $state = new StreamedCall($sink);
            try {
                $promise = $this->configure(Http::createPendingRequest(), self::NDJSON)
                    ->setHandler($handler)
                    ->withOptions([
                        'sink' => $state->sink,
                        'on_headers' => fn (ResponseInterface $response) => $state->headers($response),
                        // A redirect would write a second body into the sink
                        'allow_redirects' => false,
                    ])
                    ->async()
                    ->post($this->callUrl($this->url()), $body);
                // Laravel 13's lazy promise starts the transfer when built: every call's now, before any is waited for
                if (method_exists($promise, 'buildPromise')) {
                    $promise = $promise->buildPromise();
                }
                $state->promise = $promise->then(
                    function (mixed $value) use ($state): void {
                        $state->settled = $value ?? new RenderFailed('the call failed: no answer');
                    },
                    function (mixed $reason) use ($state): void {
                        $state->settled = $reason instanceof Throwable
                            ? $reason
                            : new RenderFailed('the call failed: no answer');
                    },
                );
            } catch (Throwable $error) {
                $state->settled = $error;
            }
        }

        $endedAt = null;
        while (true) {
            foreach ($states as $i => $state) {
                if ($state->end !== null) {
                    continue;
                }
                try {
                    if ($state->streaming) {
                        $state->end = $this->read($i, $state, $state->unread(), $line);
                    }
                    if ($state->end === null && $state->settled !== null) {
                        $state->end = $this->settle($i, $state, $line, microtime(true) - $started);
                    }
                } catch (RenderFailed $failure) {
                    $state->end = $failure;
                }
                if ($state->end !== null && $ended !== null) {
                    $ended($i, $state->end);
                }
            }
            if ($tick !== null) {
                $tick();
            }
            $open = array_filter($states, fn (StreamedCall $state): bool => $state->end === null);
            $running = array_filter($states, fn (StreamedCall $state): bool =>
                $state->settled === null && $state->promise !== null);
            if ($open === []) {
                // Every end line came: a moment for the transfers to complete (Laravel's response events), no more
                $endedAt ??= microtime(true);
                if ($running === [] || microtime(true) - $endedAt > self::POLL) {
                    break;
                }
            }
            if ($handler instanceof CurlMultiHandler) {
                $handler->tick();
            } elseif ($running !== []) {
                reset($running)->promise?->wait(false);
            }
            Promise\Utils::queue()->run();
        }
        foreach ($states as $state) {
            fclose($state->sink);
        }

        return array_values(array_map(
            fn (StreamedCall $state): array|RenderFailed => $state->end ?? new RenderFailed('the call failed'),
            $states,
        ));
    }

    /**
     * The complete lines of what arrived: each start and app line to `$line`; the end line returned, else null
     *
     * @param callable(int, array<string, mixed>): void $line
     *
     * @return array<string, mixed>|null
     *
     * @throws RenderFailed for a line that is not the service's
     */
    private function read(int $call, StreamedCall $state, string $text, callable $line): ?array
    {
        $state->buffer .= $text;
        while (($at = strpos($state->buffer, "\n")) !== false) {
            $one = trim(substr($state->buffer, 0, $at));
            $state->buffer = substr($state->buffer, $at + 1);
            if ($one === '') {
                continue;
            }
            $data = self::line($one);
            if ($data['type'] === 'end') {
                return $data;
            }
            $line($call, $data);
        }

        return null;
    }

    /**
     * How a call ended, once its promise settled: its end line (read now with a fake, or with the bytes left), or why
     * it has none
     *
     * @param callable(int, array<string, mixed>): void $line
     *
     * @return array<string, mixed>
     *
     * @throws RenderFailed
     */
    private function settle(int $call, StreamedCall $state, callable $line, float $elapsed): array
    {
        $settled = $state->settled;
        if (!$settled instanceof Response) {
            if ($state->streaming) {
                // What arrived before it broke
                $end = $this->read($call, $state, $state->unread() . "\n", $line);
                if ($end !== null) {
                    return $end;
                }
                throw $elapsed >= $this->timeout() - self::POLL
                    ? new RenderFailed("no end within {$this->timeout()} s")
                    : new RenderFailed('the stream ended without its end line'
                        . ($settled instanceof Throwable ? ": {$settled->getMessage()}" : ''));
            }
            if ($settled instanceof ConnectionException) {
                throw new RenderFailed(
                    "no answer within {$this->timeout()} s or no connection: {$settled->getMessage()}",
                    0,
                    $settled,
                );
            }
            if ($settled instanceof RenderFailed) {
                throw $settled;
            }
            $message = $settled instanceof Throwable ? $settled->getMessage() : 'no answer';
            throw new RenderFailed("the call failed: {$message}", 0, $settled instanceof Throwable ? $settled : null);
        }
        if (!$state->streaming) {
            // A fake, or headers that refused it: checked as they would have been
            $state->headers($settled->toPsrResponse());
            if ($state->refused !== null) {
                $text = $settled->status() === 200 ? '' : Str::limit(trim($state->text()), 200);
                throw new RenderFailed($state->refused . ($text === '' ? '' : ": {$text}"));
            }
        }
        // The rest, a last line without its newline too
        $end = $this->read($call, $state, $state->unread() . "\n", $line);
        if ($end !== null) {
            return $end;
        }
        throw $elapsed >= $this->timeout() - self::POLL
            ? new RenderFailed("no end within {$this->timeout()} s")
            : new RenderFailed('the stream ended without its end line');
    }

    /**
     * One line of a streamed answer, checked
     *
     * @return array<string, mixed>
     *
     * @throws RenderFailed
     */
    private static function line(string $text): array
    {
        $data = json_decode($text, true);
        $type = is_array($data) ? ($data['type'] ?? null) : null;
        if ($type === 'start') {
            if (is_string($data['head'] ?? null)) {
                return $data;
            }
        } elseif ($type === 'app') {
            $islands = $data['islands'] ?? null;
            if (
                is_string($data['app'] ?? null)
                && is_string($data['markup'] ?? null)
                && is_array($islands)
                && array_is_list($islands)
                && (!isset($data['head']) || is_string($data['head']))
            ) {
                return $data;
            }
        } elseif ($type === 'rest') {
            if (
                is_string($data['app'] ?? null)
                && is_string($data['id'] ?? null)
                && is_string($data['html'] ?? null)
                && (!isset($data['error']) || is_string($data['error']))
            ) {
                return $data;
            }
        } elseif ($type === 'end') {
            $cookies = $data['cookies'] ?? [];
            if (is_array($cookies) && array_is_list($cookies) && array_filter($cookies, 'is_string') === $cookies) {
                return $data;
            }
        }

        throw new RenderFailed('a line of the answer is not the service\'s: ' . Str::limit($text, 120));
    }

    /**
     * What a call sends: the islands, the page's request, and the context, base, seed, cargo (the islands' apps'),
     * nonce and `inOrder` when there are
     *
     * @param list<array{app: string, props?: stdClass, id?: string}> $islands
     * @param string|list<string>|null $context
     * @param array<string, mixed> $cargo
     *
     * @return array<string, mixed>
     *
     * @throws RenderFailed for a page base that is no path
     */
    private function body(
        array $islands,
        Request $request,
        string|array|null $context,
        ?string $base,
        ?string $seed,
        array $cargo = [],
        bool $inOrder = false,
    ): array {
        $body = ['islands' => $islands, 'request' => $this->requestInfo($request)];
        if (is_array($context)) {
            $context = array_values(array_filter($context, fn (mixed $one): bool => is_string($one) && $one !== ''));
            $context = count($context) === 1 ? $context[0] : $context;
        }
        if ($context !== null && $context !== '' && $context !== []) {
            $body['context'] = $context;
        }
        $base = $this->base($base);
        if ($base !== null) {
            $body['base'] = $base;
        }
        if ($seed !== null && $seed !== '') {
            $body['seed'] = $seed;
        }
        // Only the apps of the call's islands: the service ignores the others
        $given = array_intersect_key($cargo, array_flip(array_column($islands, 'app')));
        if ($given !== []) {
            $body['cargo'] = (object) $given;
        }
        $nonce = $this->nonce();
        if ($nonce !== null) {
            $body['nonce'] = $nonce;
        }
        if ($inOrder) {
            // An island's HTML in parts (React's Suspense parts), each written after it as it comes
            $body['inOrder'] = true;
        }

        return $body;
    }

    /**
     * The call's options: the timeout, the process's kept connections and the socket (curlOptions), what it accepts
     * (JSON, or the stream), the user agent and the secret
     */
    private function configure(PendingRequest $pending, string $accept = 'application/json'): PendingRequest
    {
        $timeout = $this->timeout();
        $options = ['timeout' => $timeout, 'connect_timeout' => $timeout];
        $curl = $this->curlOptions();
        if ($curl !== []) {
            $options['curl'] = $curl;
        }
        $pending = $pending->withOptions($options)
            ->accept($accept)
            ->withUserAgent(self::USER_AGENT);
        $secret = (string) $this->config->get('mariner.secret', '');

        return $secret === '' ? $pending : $pending->withToken($secret);
    }

    private function timeout(): float
    {
        return max(0.001, (float) $this->config->get('mariner.timeout', 1.5));
    }

    /**
     * The answer to a call, checked: a response, or what the call threw (a pool gives it as its result)
     *
     * @param list<array{app: string}> $islands
     *
     * @throws RenderFailed
     */
    private function result(mixed $response, array $islands): RenderResult
    {
        if ($response instanceof ConnectionException) {
            throw new RenderFailed(
                "no answer within {$this->timeout()} s or no connection: {$response->getMessage()}",
                0,
                $response,
            );
        }
        if ($response instanceof Throwable) {
            throw new RenderFailed("the call failed: {$response->getMessage()}", 0, $response);
        }
        if (!$response instanceof Response) {
            throw new RenderFailed('the call failed: no answer');
        }
        if ($response->status() !== 200) {
            $text = Str::limit(trim($response->body()), 200);
            throw new RenderFailed("the service answered {$response->status()}" . ($text === '' ? '' : ": {$text}"));
        }
        $data = json_decode($response->body(), true);
        if (!is_array($data)) {
            throw new RenderFailed('the service\'s answer is not JSON');
        }

        return RenderResult::from($data, $islands);
    }

    /**
     * The page's URL and the headers configured to go along (`mariner.forward_headers`; the cookies
     * `mariner.forward_cookies` names, or all)
     *
     * @return array{url: string, headers: stdClass}
     */
    public function requestInfo(Request $request): array
    {
        $headers = new stdClass();
        foreach ((array) $this->config->get('mariner.forward_headers', []) as $name) {
            $name = strtolower(trim((string) $name));
            $value = $request->headers->get($name);
            if ($name === '' || $value === null || $value === '') {
                continue;
            }
            if ($name === 'cookie') {
                $value = $this->cookies($value);
                if ($value === '') {
                    continue;
                }
            }
            $headers->{$name} = $value;
        }

        return ['url' => $request->fullUrl(), 'headers' => $headers];
    }

    /** The Cookie header with only the cookies `mariner.forward_cookies` names (all when it names none) */
    private function cookies(string $header): string
    {
        $names = $this->config->get('mariner.forward_cookies');
        if (!is_array($names)) {
            return $header;
        }
        $kept = [];
        foreach (explode(';', $header) as $pair) {
            $name = trim(explode('=', $pair, 2)[0]);
            if ($name !== '' && in_array($name, $names, true)) {
                $kept[] = trim($pair);
            }
        }

        return implode('; ', $kept);
    }

    /**
     * The page base to send: the one given, else `mariner.base`; null for none
     *
     * @throws RenderFailed when it is not a path starting with `/`
     */
    private function base(?string $base): ?string
    {
        $base = trim((string) ($base ?? $this->config->get('mariner.base') ?? ''));
        if ($base === '') {
            return null;
        }
        if (preg_match('~^/[^?#]*$~', $base) !== 1) {
            throw new RenderFailed("the page base {$base} is not a path starting with / (no query or hash)");
        }

        return $base;
    }

    /** The page's CSP nonce, when Laravel's Vite has one (`Vite::useCspNonce()`) */
    /** The page's CSP nonce (Laravel's Vite nonce), which the service puts on what it embeds */
    public function nonce(): ?string
    {
        if (!class_exists(\Illuminate\Foundation\Vite::class)) {
            return null;
        }
        $nonce = Vite::cspNonce();

        return is_string($nonce) && $nonce !== '' ? $nonce : null;
    }
}
