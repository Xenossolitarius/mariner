<?php

declare(strict_types=1);

namespace Mariner\Laravel\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Log;
use Mariner\Laravel\PagePipe;
use Mariner\Laravel\PageRenderer;
use Mariner\Laravel\PageStreamer;
use Mariner\Laravel\PageView;
use Mariner\Laravel\RenderClient;
use Mariner\Laravel\StreamOutput;
use Symfony\Component\HttpFoundation\BinaryFileResponse;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpFoundation\ResponseHeaderBag;
use Symfony\Component\HttpFoundation\StreamedResponse;

/**
 * The `mariner` middleware: renders the response's `<mariner-island … ssr>` islands with one call to the render
 * service, or one per microfrontend (a 200 HTML response that is not streamed or binary), then puts the page view's
 * cookies and `no-store` on any response; on a streamed HTML page, the seed cookie for a visitor without one. In
 * streamed mode (`mariner.stream`, or the parameters `stream` and `in-order`) the page goes out as its islands render
 * (`PageStreamer`): in any order, the page at once and each microfrontend's result as it renders; in order, the page
 * top to bottom, each island in its place once its result came. Its parameters: `stream`, `in-order` or `buffered`,
 * and the page base of its routes (`mariner:/shop`, `mariner:/shop,in-order`), in place of `mariner.base`. Every app
 * given cargo (`Mariner::cargo()`) gets one cargo script in the page: the answer's, else the middleware's (before
 * `</head>`; streamed, there for an app with no `ssr` island, else by the end of the body). In proxy mode (Mariner in
 * front of the site, `sail serve --proxy`: the request's `Mariner-Proxy` header, or `mariner.proxy`) it renders
 * nothing and streams nothing: the page keeps its `ssr` islands and gets its cargo scripts, and the response tells
 * Mariner the mode (`Mariner-Stream`) and the base (`Mariner-Base`) it would have used. With the pipe form
 * (`mariner.form` `pipe`, `PagePipe`) the page goes to Mariner's page endpoint as proxy mode makes it, and Mariner's
 * answer goes to the client: read whole (buffered), or as it arrives (streamed, the same parameters choosing the mode).
 * With `mariner.island_redirects`, a buffered page whose island's app redirected while it rendered is a 302 there
 * (proxy mode: Mariner is told so, `Mariner-Island-Redirects`).
 */
final class RenderIslands
{
    public function __construct(
        private readonly PageRenderer $renderer,
        private readonly PageView $view,
        private readonly RenderClient $client,
        private readonly PageStreamer $streamer,
        private readonly StreamOutput $output,
        private readonly PagePipe $pipe,
    ) {
    }

    public function handle(Request $request, Closure $next, string ...$options): mixed
    {
        $base = null;
        $stream = $this->client->streamOrder();
        // The route's own choice (`buffered` too), else the config's: what proxy mode tells Mariner
        $chosen = $stream;
        foreach ($options as $option) {
            match (strtolower(trim($option))) {
                'stream', PageStreamer::ANY_ORDER => $chosen = $stream = PageStreamer::ANY_ORDER,
                PageStreamer::IN_ORDER => $chosen = $stream = PageStreamer::IN_ORDER,
                'buffered' => [$stream, $chosen] = [null, 'buffered'],
                default => $base ??= $option,
            };
        }
        $response = $next($request);
        if (!$response instanceof Response) {
            return $response;
        }
        if ($this->client->proxied($request)) {
            $this->forProxy($request, $response, $chosen, $base);

            return $response;
        }
        if ($this->renders($request, $response)) {
            if ($this->pipe->takes($response)) {
                return $this->piped($response, $request, $base, $stream);
            }
            if ($stream !== null && $this->client->enabled()) {
                $streamed = $this->stream($response, $request, $base, $stream);
                if ($streamed !== null) {
                    $this->view->applyTo($streamed);

                    return $streamed;
                }
            }
            $content = (string) $response->getContent();
            $html = $this->renderer->render($content, $request, $base);
            if ($this->view->location() !== null) {
                $this->redirect($response, $this->view->location());
                $this->view->applyTo($response);

                return $response;
            }
            // The cargo the backend gave (`Mariner::cargo()`) whose script no answer brought: before `</head>`
            $html = $this->renderer->embedCargo($html ?? $content) ?? $html;
            if ($html !== null) {
                $this->replaceContent($response, $html);
            }
        } elseif ($response instanceof StreamedResponse && $this->client->enabled() && $this->isPage($response)) {
            // `Mariner::island()` renders while the stream is sent, after the headers: the seed its calls send (drawn
            // now for a visitor without one) gets its cookie here, as the service would set it
            $cookie = $this->view->seedCookie($request);
            if ($cookie !== null) {
                $response->headers->setCookie($cookie);
            }
        }
        $this->view->applyTo($response);

        return $response;
    }

    /**
     * Proxy mode: Mariner in front renders the page, so its `ssr` islands stay as they are; it gets the cargo scripts
     * (Mariner reads them as the page view's cargo) and the mode, the base and what an island's redirect does, unless
     * the response set them itself
     */
    private function forProxy(Request $request, Response $response, ?string $stream, ?string $base): void
    {
        if (!$this->isPage($response)) {
            return;
        }
        if ($this->renders($request, $response)) {
            $html = $this->renderer->embedCargo((string) $response->getContent());
            if ($html !== null) {
                $this->replaceContent($response, $html);
            }
        }
        $base = trim((string) ($base ?? $this->client->configuredBase()));
        if ($stream !== null && !$response->headers->has(RenderClient::STREAM_HEADER)) {
            $response->headers->set(RenderClient::STREAM_HEADER, $stream);
        }
        if ($base !== '' && !$response->headers->has(RenderClient::BASE_HEADER)) {
            $response->headers->set(RenderClient::BASE_HEADER, $base);
        }
        if ($this->client->islandRedirects() && !$response->headers->has(RenderClient::REDIRECTS_HEADER)) {
            $response->headers->set(RenderClient::REDIRECTS_HEADER, '1');
        }
    }

    /**
     * The page through the page endpoint's pipe: Mariner's answer read whole into the response (or the page without
     * `ssr` when the call failed), or a streamed response with the page's headers that writes the answer as it
     * arrives, or an island's redirect; the answer's `Cache-Control`, `Vary`, cookies and `X-Accel-Buffering` on it.
     * Buffered when PHP compresses its output
     */
    private function piped(Response $response, Request $request, ?string $base, ?string $stream): Response
    {
        if ($stream !== null && $this->output->compressed()) {
            Log::warning('Mariner: PHP compresses the output (zlib.output_compression or ob_gzhandler), so the page '
                . 'renders buffered: streamed mode needs it off');
            $stream = null;
        }
        $piped = $this->pipe->send((string) $response->getContent(), $request, $base, $stream, $response->headers);
        if ($piped->send !== null) {
            $streamed = self::streamedResponse($piped->send, $response->getStatusCode(), clone $response->headers);
            $streamed->setProtocolVersion($response->getProtocolVersion());
            $streamed->headers->remove('Content-Length');
            $piped->applyTo($streamed->headers);
            $this->view->applyTo($streamed);

            return $streamed;
        }
        if ($piped->location !== null) {
            $this->redirect($response, $piped->location);
        } elseif ($piped->html !== null) {
            $this->replaceContent($response, $piped->html);
        }
        $piped->applyTo($response->headers);
        $this->view->applyTo($response);

        return $response;
    }

    /**
     * The page streamed: its headers kept, `no-store, private`, `X-Accel-Buffering: no` and the seed cookie for a
     * visitor without one (sent before any island renders); null when it has no island to render, or when PHP
     * compresses its output (then it renders buffered)
     */
    private function stream(Response $response, Request $request, ?string $base, string $order): ?StreamedResponse
    {
        if ($this->output->compressed()) {
            Log::warning('Mariner: PHP compresses the output (zlib.output_compression or ob_gzhandler), so the page '
                . 'renders buffered: streamed mode needs it off');

            return null;
        }
        $send = $this->streamer->prepare((string) $response->getContent(), $request, $base, $this->output, $order);
        if ($send === null) {
            return null;
        }
        $streamed = self::streamedResponse($send, $response->getStatusCode(), clone $response->headers);
        $streamed->setProtocolVersion($response->getProtocolVersion());
        $streamed->headers->remove('Content-Length');
        $streamed->headers->set('Cache-Control', 'no-store, private');
        $streamed->headers->set('X-Accel-Buffering', 'no');
        $cookie = $this->view->seedCookie($request);
        if ($cookie !== null) {
            $streamed->headers->setCookie($cookie);
        }

        return $streamed;
    }

    /**
     * A streamed response with the page's header bag: given to the constructor where it takes one (Symfony 8.1+, which
     * deprecates setting the property: Laravel 13), else set (Symfony 7: Laravel 12)
     */
    private static function streamedResponse(callable $send, int $status, ResponseHeaderBag $headers): StreamedResponse
    {
        static $takesBag = null;
        $takesBag ??= str_contains(
            (string) (new \ReflectionMethod(StreamedResponse::class, '__construct'))->getParameters()[2]->getType(),
            'ResponseHeaderBag',
        );
        if ($takesBag) {
            return new StreamedResponse($send, $status, $headers);
        }
        $streamed = new StreamedResponse($send, $status);
        $streamed->headers = $headers;

        return $streamed;
    }

    /** The page's response made a redirect: no body nor the headers about it, never stored, its cookies kept */
    private function redirect(Response $response, string $location): void
    {
        $this->replaceContent($response, '');
        foreach (['Content-Disposition', 'Content-Language', 'Content-Type', 'ETag', 'Last-Modified'] as $name) {
            $response->headers->remove($name);
        }
        $response->setStatusCode(Response::HTTP_FOUND);
        $response->headers->set('Location', $location);
        $response->headers->set('Cache-Control', 'no-store');
    }

    private function renders(Request $request, Response $response): bool
    {
        if ($request->isMethod('HEAD') || $response->getStatusCode() !== 200) {
            return false;
        }
        if ($response instanceof StreamedResponse || $response instanceof BinaryFileResponse) {
            return false;
        }
        if ($response->headers->has('Content-Encoding') || !$this->isPage($response)) {
            return false;
        }

        return is_string($response->getContent());
    }

    /** An HTML page (or a response of no type), not a download */
    private function isPage(Response $response): bool
    {
        if (str_starts_with(strtolower((string) $response->headers->get('Content-Disposition')), 'attachment')) {
            return false;
        }
        $type = $response->headers->get('Content-Type');

        return $type === null || str_starts_with(strtolower(trim($type)), 'text/html');
    }

    /** The new content, keeping a Laravel response's original (the view, for tests' assertions) */
    private function replaceContent(Response $response, string $html): void
    {
        $original = property_exists($response, 'original') ? $response->original : null;
        $response->setContent($html);
        if (property_exists($response, 'original')) {
            $response->original = $original;
        }
        $response->headers->remove('Content-Length');
    }
}
