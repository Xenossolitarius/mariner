<?php

declare(strict_types=1);

namespace Mariner\Laravel;

use Illuminate\Http\Request;
use Illuminate\Support\Facades\Log;
use Mariner\Laravel\Html\Edits;
use Mariner\Laravel\Html\Page;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpFoundation\ResponseHeaderBag;

/**
 * The pipe form (`mariner.form` `pipe`): the page goes to Mariner's page endpoint as it is, and Mariner's answer, the
 * page with its islands rendered, goes to the browser. The page posted is what proxy mode makes: its `ssr` islands as
 * written and each app given cargo (`Mariner::cargo()`) as an embedded script before `</head>`, which Mariner reads as
 * the page view's cargo. Buffered, the answer is read whole and becomes the response's content; streamed (`in-order`,
 * `any-order`), it is written to the client as it arrives. Until the answer's first byte (within `mariner.timeout`),
 * any failure sends the page as it was posted, its islands without `ssr`, with one log line; after it the answer is
 * the page: a streamed one that breaks off ends short, with one log line (a buffered one, not sent yet, falls back).
 * With `mariner.island_redirects`, a buffered answer naming an island's redirect (`Mariner-Island-Redirect`) makes the
 * page that redirect.
 */
final class PagePipe
{
    /**
     * A `<mariner-island` start tag with an `ssr` attribute (quoted values skipped): a page with one is sent. One that
     * is no tag (in a comment or a script) costs a call that changes nothing
     */
    private const SSR_ISLAND = '/<mariner-island(?=[\s\/>])(?:"[^"]*"|\'[^\']*\'|[^>"\'])*?[\s\/"\']ssr(?=[\s=\/>])/i';

    /** The page's own headers the answer depends on, sent as `Mariner-Page-*` */
    private const PAGE_HEADERS = ['cache-control', 'content-security-policy', 'vary'];

    public function __construct(
        private readonly RenderClient $client,
        private readonly PageView $view,
        private readonly PageRenderer $renderer,
        private readonly StreamOutput $output,
    ) {
    }

    /**
     * Whether the pipe takes this page: the form is `pipe`, a render service is set, no render call of the page view
     * went before (`Mariner::island()`: the pipe carries no context) and the page is UTF-8 (or names no charset)
     */
    public function takes(Response $response): bool
    {
        if ($this->client->form() !== RenderClient::FORM_PIPE || !$this->client->enabled()) {
            return false;
        }
        if ($this->view->calledBefore()) {
            return false;
        }
        $charset = $response->getCharset();
        if (preg_match('/;\s*charset\s*=\s*"?([^";\s]+)/i', (string) $response->headers->get('Content-Type'), $found)) {
            $charset = $found[1];
        }

        return $charset === null || in_array(strtolower($charset), ['utf-8', 'utf8'], true);
    }

    /**
     * The page through the pipe: what becomes of it (see the class)
     *
     * @param string|null $base the page base (null: `mariner.base`)
     * @param string|null $stream `PageStreamer::ANY_ORDER`, `PageStreamer::IN_ORDER`, or null (buffered)
     * @param ResponseHeaderBag $headers the page's headers (its `Cache-Control`, `Content-Security-Policy` and `Vary`
     *     go along)
     */
    public function send(
        string $html,
        Request $request,
        ?string $base,
        ?string $stream,
        ResponseHeaderBag $headers,
    ): PipedPage {
        if (stripos($html, '<mariner-island') === false || preg_match(self::SSR_ISLAND, $html) !== 1) {
            // Nothing to render: the cargo scripts, as the render form writes them
            return new PipedPage($this->renderer->embedCargo($html));
        }
        // The page as proxy mode makes it: Mariner reads the cargo scripts as the page view's cargo
        $page = $this->renderer->embedCargo($html, true) ?? $html;
        $pageHeaders = [];
        foreach (self::PAGE_HEADERS as $name) {
            $value = implode(', ', array_filter($headers->all($name), fn (?string $one): bool => $one !== null));
            if ($value !== '') {
                $pageHeaders[$name] = $value;
            }
        }
        // Laravel's Vite nonce on a page whose policy header is not set yet: Mariner reads the nonce from a policy
        $nonce = $this->client->nonce();
        if ($nonce !== null && !isset($pageHeaders['content-security-policy'])) {
            $pageHeaders['content-security-policy'] = "script-src 'nonce-{$nonce}'";
        }

        try {
            $answer = $this->client->pipe($page, $request, $pageHeaders, $base, $stream);
            $first = $answer->first();
        } catch (RenderFailed $failure) {
            Log::warning("Mariner: the page endpoint failed, the page's islands render in the browser: "
                . $failure->getMessage(), $this->client->target(page: true));

            return new PipedPage($this->withoutSsr($page));
        }

        $head = $answer->head();
        $copied = [];
        foreach (['Cache-Control', 'X-Accel-Buffering'] as $name) {
            $value = $head->getHeaderLine($name);
            if ($value !== '') {
                $copied[$name] = $value;
            }
        }
        $vary = $head->getHeaderLine('Vary');
        $cookies = $head->getHeader('Set-Cookie');
        $location = $stream === null ? $head->getHeaderLine(RenderClient::ISLAND_REDIRECT_HEADER) : '';
        if ($location !== '' && $this->client->islandRedirects()) {
            try {
                // The page read to its end and left: the connection is kept for the next call
                $answer->rest();
            } catch (RenderFailed) {
                // Where to go is known
            } finally {
                $answer->close();
            }

            return new PipedPage(cookies: $cookies, location: $location);
        }
        self::logErrors($head->getHeaderLine(RenderClient::ISLAND_ERRORS_HEADER));

        if ($stream === null) {
            try {
                $body = $first . $answer->rest();
            } catch (RenderFailed $failure) {
                // Nothing went out yet: the page as it was posted
                Log::warning("Mariner: the page endpoint's answer broke off, the page's islands render in the "
                    . 'browser: ' . $failure->getMessage(), $this->client->target(page: true));

                return new PipedPage($this->withoutSsr($page));
            } finally {
                $answer->close();
            }

            return new PipedPage($body, null, $copied, $vary, $cookies);
        }

        $output = $this->output;
        $send = static function () use ($answer, $first, $output): void {
            try {
                $output->write($first);
                while (($bytes = $answer->next()) !== null) {
                    $output->write($bytes);
                }
            } catch (RenderFailed $failure) {
                Log::warning("Mariner: the page endpoint's answer broke off, the page ends short: "
                    . $failure->getMessage());
            } finally {
                $answer->close();
            }
        };

        return new PipedPage(null, $send, $copied, $vary, $cookies);
    }

    /** The page with its `ssr` islands (those the middleware renders) without `ssr`: they mount in the browser */
    private function withoutSsr(string $page): string
    {
        $parsed = Page::parse($page);
        $edits = new Edits();
        foreach (PageRenderer::ssrIslands($parsed) as $island) {
            $this->renderer->removeSsr($edits, $island->tag, $page);
        }

        return $edits->apply($page);
    }

    /** `Mariner-Island-Errors` (`[{ app, id?, error }]`), logged once */
    private static function logErrors(string $report): void
    {
        if ($report === '') {
            return;
        }
        $islands = json_decode($report, true);
        if (!is_array($islands)) {
            Log::warning("Mariner: islands the page endpoint could not render, left to the browser: {$report}");

            return;
        }
        $left = [];
        foreach ($islands as $island) {
            if (!is_array($island)) {
                continue;
            }
            $name = (string) ($island['app'] ?? '');
            if (is_string($island['id'] ?? null) && $island['id'] !== '') {
                $name .= " ({$island['id']})";
            }
            $left[] = $name . ': ' . (string) ($island['error'] ?? '');
        }
        Log::warning('Mariner: islands the page endpoint could not render, left to the browser: '
            . implode('; ', $left));
    }
}
