<?php

declare(strict_types=1);

namespace Mariner\Laravel\Tests;

use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Route;
use Mariner\Laravel\Facades\Mariner;
use Mariner\Laravel\StreamOutput;
use PHPUnit\Framework\Attributes\DataProvider;
use Symfony\Component\HttpFoundation\StreamedResponse;

/**
 * Streamed mode (`mariner:stream`, `mariner.stream`): the page at once with `stream` islands showing their fallbacks,
 * then each microfrontend's result as its render finishes, then the rest; failures leave islands to the browser
 */
final class StreamedModeTest extends TestCase
{
    private const SEED = '/^[\w-]{16}$/';

    private const PORT = 4960;

    private const OUTPUT_PORT = 4961;

    public function testSendsThePageAtOnceThenEachResultBeforeTheBodyEnds(): void
    {
        $this->fakeStream(self::ndjson(
            self::appLine('cart', 'mariner-1'),
            self::appLine('catalog', 'catalog-1'),
            self::endLine(),
        ));
        Route::get('/shop', fn () => self::fixture('shop'))->middleware('mariner:stream');

        $response = $this->get('/shop')->assertOk();
        $this->assertInstanceOf(StreamedResponse::class, $response->baseResponse);

        // The headers, decided before the first byte and before any call: no-store, no proxy buffering, the seed's
        // cookie
        Http::assertNothingSent();
        $this->assertTrue($response->headers->hasCacheControlDirective('no-store'));
        $this->assertTrue($response->headers->hasCacheControlDirective('private'));
        $this->assertSame('no', $response->headers->get('X-Accel-Buffering'));
        $this->assertFalse($response->headers->has('Content-Length'));
        $cookies = $response->headers->getCookies();
        $this->assertCount(1, $cookies);
        $this->assertSame('mariner_seed', $cookies[0]->getName());

        // Then one call, streamed: the islands with their ids (one assigned), the seed whose cookie went out
        $content = $response->streamedContent();
        $this->assertCount(1, Http::recorded());
        [$request] = Http::recorded()->first();
        $this->assertSame(['application/x-ndjson'], $request->header('Accept'));
        $body = self::body($request);
        $this->assertSame(['catalog-1', 'mariner-1'], array_column($body['islands'], 'id'));
        $this->assertMatchesRegularExpression(self::SEED, $body['seed']);
        $this->assertSame($cookies[0]->getValue(), $body['seed']);

        // `ssr` became `stream` (the fallbacks kept, the JSON script too), the results before </body>, in arrival order
        $results = self::markup('cart', 'mariner-1') . self::markup('catalog', 'catalog-1');
        $this->assertSame(self::streamedShop($results), $content);
    }

    public function testOneCallPerAppWhenCallsAreApp(): void
    {
        config(['mariner.calls' => 'app']);
        Http::preventStrayRequests();
        Http::fake(function (Request $request) {
            $island = self::body($request)['islands'][0];

            return self::ndjsonResponse(self::ndjson(self::appLine($island['app'], $island['id']), self::endLine()));
        });
        Route::get('/shop', fn () => self::fixture('shop'))->middleware('mariner:stream');

        $response = $this->get('/shop');
        $content = $response->streamedContent();

        $calls = array_map(fn (array $call): array => self::body($call[0]), Http::recorded()->all());
        $this->assertSame([['catalog'], ['cart']], array_map(
            fn (array $body): array => array_column($body['islands'], 'app'),
            $calls,
        ));
        $this->assertSame($calls[0]['seed'], $calls[1]['seed']);
        $this->assertStringContainsString(self::markup('catalog', 'catalog-1'), $content);
        $this->assertStringContainsString(self::markup('cart', 'mariner-1') . '</body>', $content);
    }

    public function testAFailedCallLeavesItsIslandsStreamingAndThePageEnds(): void
    {
        config(['mariner.calls' => 'app']);
        Log::spy();
        Http::preventStrayRequests();
        Http::fake(function (Request $request) {
            $island = self::body($request)['islands'][0];

            return $island['app'] === 'cart'
                ? Http::response('Internal Server Error', 500)
                : self::ndjsonResponse(self::ndjson(self::appLine('catalog', 'catalog-1'), self::endLine()));
        });
        Route::get('/shop', fn () => self::fixture('shop'))->middleware('mariner:stream');

        $content = $this->get('/shop')->streamedContent();

        // The cart island stays a `stream` island, which the island runtime mounts when the document ends
        $this->assertSame(self::streamedShop(self::markup('catalog', 'catalog-1')), $content);
        Log::shouldHaveReceived('warning')->once()->withArgs(fn (string $message): bool =>
            str_contains($message, 'cart mount in the browser') && str_contains($message, 'answered 500'));
    }

    public function testAStreamWithoutItsEndLineFailsAfterTheLinesItGave(): void
    {
        Log::spy();
        $this->fakeStream(self::ndjson(self::appLine('catalog', 'catalog-1')));
        Route::get('/shop', fn () => self::fixture('shop'))->middleware('mariner:stream');

        $content = $this->get('/shop')->streamedContent();

        $this->assertSame(self::streamedShop(self::markup('catalog', 'catalog-1')), $content);
        Log::shouldHaveReceived('warning')->once()->withArgs(fn (string $message): bool =>
            str_contains($message, 'cart mount in the browser') && str_contains($message, 'without its end line'));
    }

    public function testWithNoResultAtAllThePageEndsWithItsFallbacks(): void
    {
        Log::spy();
        Http::preventStrayRequests();
        Http::fake([self::URL => Http::failedConnection('cURL error 7: Failed to connect')]);
        Route::get('/shop', fn () => self::fixture('shop'))->middleware('mariner:stream');

        $content = $this->get('/shop')->streamedContent();

        $this->assertSame(self::streamedShop(''), $content);
        Log::shouldHaveReceived('warning')->once()->withArgs(fn (string $message): bool =>
            str_contains($message, 'catalog, cart mount in the browser') && str_contains($message, 'no connection'));
    }

    public function testAnAnswerThatIsNoStreamIsAFailedCall(): void
    {
        Log::spy();
        $this->fakeAnswer(self::answer([
            self::rendered('catalog', '<ul>boots</ul>'),
            self::rendered('cart', '<p>3</p>'),
        ]));
        Route::get('/shop', fn () => self::fixture('shop'))->middleware('mariner:stream');

        $this->assertSame(self::streamedShop(''), $this->get('/shop')->streamedContent());
        Log::shouldHaveReceived('warning')->once()->withArgs(fn (string $message): bool =>
            str_contains($message, 'not a stream'));
    }

    public function testAVisitorWithASeedSendsNoneAndGetsNoCookie(): void
    {
        $this->fakeStream(self::ndjson(
            self::appLine('catalog', 'catalog-1'),
            self::appLine('cart', 'mariner-1'),
            self::endLine(),
        ));
        Route::get('/shop', fn () => self::fixture('shop'))->middleware('mariner:stream');

        $response = $this->withHeaders(['Cookie' => 'mariner_seed=abc'])->get('/shop');
        $response->streamedContent();

        $this->assertArrayNotHasKey('seed', self::body(Http::recorded()->first()[0]));
        $this->assertSame([], $response->headers->getCookies());
        $this->assertTrue($response->headers->hasCacheControlDirective('no-store'));
    }

    /**
     * The page's own headers and cookies go out with the stream, its header bag given to the streamed response (Symfony
     * 8.1 deprecates setting it after: Laravel 13's)
     */
    public function testThePagesHeadersAndCookiesGoWithTheStreamWithoutADeprecation(): void
    {
        $this->fakeStream(self::ndjson(
            self::appLine('catalog', 'catalog-1'),
            self::appLine('cart', 'mariner-1'),
            self::endLine(),
        ));
        Route::get('/shop', fn () => response(self::fixture('shop'))
            ->header('X-Page', 'shop')
            ->cookie('session', 'abc'))->middleware('mariner:stream');

        $deprecations = [];
        set_error_handler(function (int $level, string $message) use (&$deprecations): bool {
            $deprecations[] = $message;

            return true;
        }, E_USER_DEPRECATED);
        try {
            $response = $this->get('/shop');
        } finally {
            restore_error_handler();
        }
        $response->streamedContent();

        $this->assertSame([], array_values(array_filter(
            $deprecations,
            fn (string $message): bool => str_contains($message, 'http-foundation'),
        )));
        $this->assertSame('shop', $response->headers->get('X-Page'));
        $this->assertSame(['session', 'mariner_seed'], array_map(
            fn ($cookie): string => $cookie->getName(),
            $response->headers->getCookies(),
        ));
        $this->assertSame('no', $response->headers->get('X-Accel-Buffering'));
    }

    public function testCookiesTheServiceReturnsOtherThanTheSeedAreLogged(): void
    {
        Log::spy();
        $this->fakeStream(self::ndjson(
            self::appLine('catalog', 'catalog-1'),
            self::appLine('cart', 'mariner-1'),
            self::endLine(['mariner_release=pr-1; Path=/']),
        ));
        Route::get('/shop', fn () => self::fixture('shop'))->middleware('mariner:stream');

        $this->get('/shop')->streamedContent();

        Log::shouldHaveReceived('warning')->once()->withArgs(fn (string $message): bool =>
            str_contains($message, 'cannot set the cookies') && str_contains($message, 'mariner_release'));
    }

    public function testCompressedOutputRendersBuffered(): void
    {
        Log::spy();
        $this->app->instance(StreamOutput::class, new class extends StreamOutput {
            public function compressed(): bool
            {
                return true;
            }
        });
        $this->fakeAnswer(self::answer([
            self::rendered('catalog', '<ul>boots</ul>', id: 'catalog-1'),
            self::rendered('cart', '<p>3 items</p>'),
        ]));
        Route::get('/shop', fn () => self::fixture('shop'))->middleware('mariner:stream');

        $response = $this->get('/shop');

        $this->assertNotInstanceOf(StreamedResponse::class, $response->baseResponse);
        $this->assertStringContainsString('<ul>boots</ul>', (string) $response->getContent());
        Log::shouldHaveReceived('warning')->once()->withArgs(fn (string $message): bool =>
            str_contains($message, 'zlib.output_compression'));
    }

    public function testTheRouteParametersWinOverTheConfig(): void
    {
        config(['mariner.stream' => true]);
        $this->fakeStream(self::ndjson(
            self::appLine('catalog', 'catalog-1'),
            self::appLine('cart', 'mariner-1'),
            self::endLine(),
        ));
        Route::get('/docs/shop', fn () => self::fixture('shop'))->middleware('mariner:/docs');
        Route::get('/plain', fn () => self::fixture('shop'))->middleware('mariner:buffered');

        // The config streams, the parameter is the base
        $response = $this->get('/docs/shop');
        $this->assertInstanceOf(StreamedResponse::class, $response->baseResponse);
        $response->streamedContent();
        $this->assertSame('/docs', self::body(Http::recorded()->first()[0])['base']);

        // `buffered` renders the page in one piece (the fake streams, so the call fails and the islands lose `ssr`)
        Log::spy();
        $this->assertNotInstanceOf(StreamedResponse::class, $this->get('/plain')->baseResponse);
    }

    public function testIdsAreAssignedAroundThePagesOwnAndADuplicateIsLeftToTheBrowser(): void
    {
        Log::spy();
        $this->fakeStream(self::ndjson(self::endLine()));
        $page = '<body><p id="mariner-1">taken</p>'
            . '<mariner-island name="a" ssr></mariner-island>'
            . '<mariner-island name="b" id="x" ssr></mariner-island>'
            . '<mariner-island name="c" id="x" ssr></mariner-island></body>';
        Route::get('/ids', fn () => $page)->middleware('mariner:stream');

        $content = $this->get('/ids')->streamedContent();

        $this->assertSame(['mariner-2', 'x'], array_column(self::body(Http::recorded()->first()[0])['islands'], 'id'));
        $this->assertSame('<body><p id="mariner-1">taken</p>'
            . '<mariner-island name="a" stream id="mariner-2"></mariner-island>'
            . '<mariner-island name="b" id="x" stream></mariner-island>'
            . '<mariner-island name="c" id="x"></mariner-island></body>', $content);
        Log::shouldHaveReceived('warning')->withArgs(fn (string $message): bool =>
            str_contains($message, 'unique ids') && str_contains($message, 'c (its id x'));
    }

    public function testAPageWithoutSsrIslandsIsLeftAlone(): void
    {
        Http::preventStrayRequests();
        Route::get('/plain', fn () => '<body><mariner-island name="promo"></mariner-island></body>')
            ->middleware('mariner:stream');

        $response = $this->get('/plain');

        $this->assertNotInstanceOf(StreamedResponse::class, $response->baseResponse);
        Http::assertNothingSent();
    }

    public function testTheInlineHelperRendersWhileTheViewIsBuiltAndItsContextGoesWithTheStream(): void
    {
        Http::preventStrayRequests();
        Http::fake(function (Request $request) {
            return $request->hasHeader('Accept', 'application/x-ndjson')
                ? self::ndjsonResponse(self::ndjson(self::appLine('cart', 'mariner-1'), self::endLine()))
                : Http::response(self::answer([self::rendered('catalog', '<ul>boots</ul>')], context: 'ctx-inline'));
        });
        Route::get('/mixed', fn () => '<body>' . Mariner::island('catalog') . Mariner::tag('cart') . '</body>')
            ->middleware('mariner:stream');

        $content = $this->get('/mixed')->streamedContent();

        $this->assertStringContainsString('data-mariner-rendered><ul>boots</ul></mariner-island>', $content);
        $this->assertStringContainsString(
            '<mariner-island name="cart" stream id="mariner-1"></mariner-island>',
            $content,
        );
        $stream = self::body(Http::recorded()->last()[0]);
        $this->assertSame('ctx-inline', $stream['context']);
        $this->assertSame(['cart'], array_column($stream['islands'], 'app'));
    }

    public function testTheStartLineGoesBeforeTheHeadEnds(): void
    {
        $head = '<link rel="stylesheet" href="/mfe/catalog/style-1.css" data-mariner-css="catalog">';
        $this->fakeStream(self::ndjson(
            self::startLine($head),
            self::appLine('cart', 'mariner-1'),
            self::appLine('catalog', 'catalog-1'),
            self::endLine(),
        ));
        Route::get('/shop', fn () => self::fixture('shop'))->middleware('mariner:stream');

        $content = $this->get('/shop')->streamedContent();

        $results = self::markup('cart', 'mariner-1') . self::markup('catalog', 'catalog-1');
        $this->assertSame(str_replace('</head>', "{$head}</head>", self::streamedShop($results)), $content);
    }

    /**
     * In order: each island in its place with its result's attributes and HTML (its JSON script kept), its app's head
     * part before it as a result template, then a bare marker; no `stream`; the start line before `</head>`
     */
    public function testInOrderWritesEachIslandInItsPlace(): void
    {
        $catalog = '<mariner-island name="catalog" id="catalog-1" ssr props=\'{"category":"boots"}\'>';
        $head = '<link rel="stylesheet" href="/mfe/cart/style-1.css" data-mariner-css="cart">';
        $this->fakeStream(self::ndjson(
            self::startLine($head),
            self::appLine('cart', 'mariner-1', head: '<script type="application/json" data-mariner="cargo" '
                . 'data-app="cart">{"n":3}</script>'),
            self::appLine('catalog', 'catalog-1'),
            self::endLine(),
        ));
        Route::get('/shop', fn () => self::fixture('shop'))->middleware('mariner:in-order');

        $response = $this->get('/shop');
        $content = $response->streamedContent();

        $this->assertTrue($response->headers->hasCacheControlDirective('no-store'));
        $asked = self::body(Http::recorded()->first()[0])['islands'];
        $this->assertSame(['catalog-1', 'mariner-1'], array_column($asked, 'id'));
        $this->assertSame(str_replace(
            [
                '</head>',
                "{$catalog}<p>…</p></mariner-island>",
                '<mariner-island ssr name="cart">
    <script type="application/json">{"currency":"EUR"}</script>
    <p>Loading the cart…</p>
  </mariner-island>',
            ],
            [
                "{$head}</head>",
                '<mariner-island name="catalog" id="catalog-1" ssr props=\'{"category":"boots"}\' '
                    . 'src="/mfe/catalog/navigator.js"><p>catalog</p></mariner-island>'
                    . '<mariner-swap hidden></mariner-swap>',
                '<template data-mariner-result="cart"><script type="application/json" data-mariner="cargo" '
                    . 'data-app="cart">{"n":3}</script></template><mariner-swap hidden></mariner-swap>'
                    . '<mariner-island ssr name="cart" id="mariner-1" src="/mfe/cart/navigator.js">'
                    . '<script type="application/json">{"currency":"EUR"}</script><p>cart</p></mariner-island>'
                    . '<mariner-swap hidden></mariner-swap>',
            ],
            self::fixture('shop'),
        ), $content);
    }

    /**
     * In order, what fails: an island the service could not render (its `src`, no `ssr`, its fallback), a call that
     * failed (no attributes, its fallback); each still followed by its marker, so it mounts there
     */
    public function testInOrderAFailedIslandGetsItsFallbackAndItsMarker(): void
    {
        config(['mariner.calls' => 'app']);
        Log::spy();
        Http::preventStrayRequests();
        Http::fake(function (Request $request) {
            $island = self::body($request)['islands'][0];

            return $island['app'] === 'cart'
                ? Http::response('Internal Server Error', 500)
                : self::ndjsonResponse(self::ndjson(
                    self::startLine(''),
                    [
                        'type' => 'app',
                        'app' => 'catalog',
                        'islands' => [[
                            'app' => 'catalog',
                            'id' => 'catalog-1',
                            'error' => 'it threw',
                            'attributes' => ['src' => '/mfe/catalog/navigator-v1.js'],
                        ]],
                        'head' => '',
                        'markup' => '',
                    ],
                    self::endLine(),
                ));
        });
        Route::get('/shop', fn () => self::fixture('shop'))->middleware('mariner:in-order');

        $content = $this->get('/shop')->streamedContent();

        $this->assertStringContainsString(
            '<mariner-island name="catalog" id="catalog-1" props=\'{"category":"boots"}\' '
                . 'src="/mfe/catalog/navigator-v1.js"><p>…</p></mariner-island><mariner-swap hidden></mariner-swap>',
            $content,
        );
        $this->assertStringContainsString('<mariner-island name="cart" id="mariner-1">
    <script type="application/json">{"currency":"EUR"}</script>
    <p>Loading the cart…</p>
  </mariner-island><mariner-swap hidden></mariner-swap>', $content);
        $this->assertStringNotContainsString(' ssr', $content);
        $this->assertStringEndsWith("</body>\n</html>", $content);
        Log::shouldHaveReceived('warning')->withArgs(fn (string $message): bool =>
            str_contains($message, 'cart mount in the browser') && str_contains($message, 'answered 500'));
        Log::shouldHaveReceived('warning')->withArgs(fn (string $message): bool =>
            str_contains($message, 'could not render') && str_contains($message, 'catalog: it threw'));
    }

    /**
     * In order, an island's HTML in parts (React's Suspense parts): the call says `inOrder`, the island and its marker
     * first, then each rest line's HTML after it, what follows once its last came; a rest that failed is logged
     */
    public function testInOrderAnIslandsHtmlInPartsFollowsIt(): void
    {
        Log::spy();
        $catalog = self::appLine('catalog', 'catalog-1');
        $catalog['islands'][0]['rest'] = true;
        $rest = fn (string $html, bool $last = false, ?string $error = null): array => array_filter([
            'type' => 'rest',
            'app' => 'catalog',
            'id' => 'catalog-1',
            'html' => $html,
            'last' => $last ?: null,
            'error' => $error,
        ], fn (mixed $value): bool => $value !== null);
        $this->fakeStream(self::ndjson(
            self::startLine(''),
            $catalog,
            $rest('<div hidden id="S:0">boots</div>'),
            self::appLine('cart', 'mariner-1'),
            $rest('<script>$RC("B:0","S:0")</script>'),
            $rest('', true, 'a late part failed'),
            self::endLine(),
        ));
        Route::get('/shop', fn () => self::fixture('shop'))->middleware('mariner:in-order');
        Route::get('/any', fn () => self::fixture('shop'))->middleware('mariner:stream');

        $content = $this->get('/shop')->streamedContent();

        $this->assertTrue(self::body(Http::recorded()->first()[0])['inOrder']);
        $island = '<mariner-island name="catalog" id="catalog-1" ssr props=\'{"category":"boots"}\' '
            . 'src="/mfe/catalog/navigator.js"><p>catalog</p></mariner-island><mariner-swap hidden></mariner-swap>'
            . '<div hidden id="S:0">boots</div><script>$RC("B:0","S:0")</script>';
        $this->assertStringContainsString($island, $content);
        // What follows the island after its pieces: the cart's island later in the page
        $this->assertGreaterThan(strpos($content, $island), strpos($content, '<mariner-island ssr name="cart"'));
        $this->assertStringEndsWith("</body>\n</html>", $content);
        Log::shouldHaveReceived('warning')->withArgs(fn (string $message): bool =>
            str_contains($message, 'catalog: a late part failed'));

        // In any order, the call asks for no parts
        Http::fake([self::URL => self::ndjsonResponse(self::ndjson(self::endLine()))]);
        $this->get('/any')->streamedContent();
        $this->assertArrayNotHasKey('inOrder', self::body(Http::recorded()->last()[0]));
    }

    /** In order with no result at all: the page as it was, each island without `ssr` and with its marker */
    public function testInOrderWithNoResultAtAllEveryIslandMountsAtItsMarker(): void
    {
        $catalog = '<mariner-island name="catalog" id="catalog-1" ssr props=\'{"category":"boots"}\'>';
        Log::spy();
        Http::preventStrayRequests();
        Http::fake([self::URL => Http::failedConnection('cURL error 7: Failed to connect')]);
        Route::get('/shop', fn () => self::fixture('shop'))->middleware('mariner:in-order');

        $content = $this->get('/shop')->streamedContent();

        $this->assertSame(str_replace(
            [
                "{$catalog}<p>…</p></mariner-island>",
                '<mariner-island ssr name="cart">',
                '<p>Loading the cart…</p>
  </mariner-island>',
            ],
            [
                '<mariner-island name="catalog" id="catalog-1" props=\'{"category":"boots"}\'><p>…</p></mariner-island>'
                    . '<mariner-swap hidden></mariner-swap>',
                '<mariner-island name="cart" id="mariner-1">',
                '<p>Loading the cart…</p>
  </mariner-island><mariner-swap hidden></mariner-swap>',
            ],
            self::fixture('shop'),
        ), $content);
        Log::shouldHaveReceived('warning')->once()->withArgs(fn (string $message): bool =>
            str_contains($message, 'catalog, cart mount in the browser') && str_contains($message, 'no connection'));
    }

    /**
     * In order, the result's attributes escaped as the island's own (a name that is none left out), the app's head
     * part before its first island only, the app's name escaped in the template
     */
    public function testInOrderEscapesTheResultAndGivesTheHeadPartOnce(): void
    {
        $this->fakeStream(self::ndjson(
            self::startLine(''),
            [
                'type' => 'app',
                'app' => 'a&b',
                'islands' => [
                    ['app' => 'a&b', 'id' => 'one', 'html' => '<p>1</p>', 'attributes' => [
                        'src' => '/mfe/a?x=1&y="2"<',
                        'ssr' => '',
                        'on click' => 'x',
                        'data-n' => 3,
                    ]],
                    ['app' => 'a&b', 'id' => 'two', 'html' => '<p>2</p>', 'attributes' => ['ssr' => '']],
                ],
                'head' => '<meta name="state">',
                'markup' => '',
            ],
            self::endLine(),
        ));
        $page = '<head></head><body><mariner-island name="a&amp;b" id="one" ssr></mariner-island><hr>'
            . '<mariner-island name="a&amp;b" id="two" ssr></mariner-island></body>';
        Route::get('/escaped', fn () => $page)->middleware('mariner:in-order');

        $content = $this->get('/escaped')->streamedContent();

        $this->assertSame('<head></head><body>'
            . '<template data-mariner-result="a&amp;b"><meta name="state"></template>'
            . '<mariner-swap hidden></mariner-swap>'
            . '<mariner-island name="a&amp;b" id="one" ssr src="/mfe/a?x=1&amp;y=&quot;2&quot;&lt;"><p>1</p>'
            . '</mariner-island><mariner-swap hidden></mariner-swap><hr>'
            . '<mariner-island name="a&amp;b" id="two" ssr><p>2</p></mariner-island>'
            . '<mariner-swap hidden></mariner-swap>'
            . '</body>', $content);
    }

    /** `in-order` and `stream` as the route's parameters, after a base too, over `mariner.stream`, and as its value */
    public function testTheOrderComesFromTheRouteElseTheConfig(): void
    {
        $this->fakeStream(self::ndjson(
            self::appLine('catalog', 'catalog-1'),
            self::appLine('cart', 'mariner-1'),
            self::endLine(),
        ));
        Route::get('/docs/in-order', fn () => self::fixture('shop'))->middleware('mariner:/docs,in-order');
        Route::get('/any', fn () => self::fixture('shop'))->middleware('mariner:stream');
        Route::get('/config', fn () => self::fixture('shop'))->middleware('mariner');

        $inOrder = $this->get('/docs/in-order')->streamedContent();
        $this->assertStringNotContainsString(' stream', $inOrder);
        $this->assertStringContainsString(
            '<p>catalog</p></mariner-island><mariner-swap hidden></mariner-swap>',
            $inOrder,
        );
        $this->assertSame('/docs', self::body(Http::recorded()->first()[0])['base']);

        config(['mariner.stream' => 'in-order']);
        $this->app->forgetScopedInstances();
        $this->assertStringContainsString(' stream ', $this->get('/any')->streamedContent());
        $this->app->forgetScopedInstances();
        $this->assertStringNotContainsString(' stream', $this->get('/config')->streamedContent());
    }

    /**
     * Against a real endpoint whose apps finish at 600, 200 and 400 ms: the page's top and the start lines (each app's
     * stylesheet, in the calls' order: one call's head) before `</head>` before any render, then the rest of the page,
     * then each result as its microfrontend finishes
     */
    #[DataProvider('calls')]
    public function testResultsArriveInTheOrderTheMicrofrontendsFinish(string $calls): void
    {
        $server = self::start(['node', __DIR__ . '/fixtures/stream-endpoint.mjs', (string) self::PORT], self::PORT);
        try {
            config(['mariner.url' => 'http://127.0.0.1:' . self::PORT . '/_mariner/render', 'mariner.calls' => $calls]);
            $parts = $this->recordParts();
            $page = '<!DOCTYPE html><html><head></head><body>'
                . Mariner::tag('slow', ['delay' => 600]) . Mariner::tag('fast', ['delay' => 200])
                . Mariner::tag('mid', ['delay' => 400]) . "\n</body></html>";
            Route::get('/timed', fn () => $page)->middleware('mariner:stream');

            $parts = $this->sendTimed('/timed', $parts);

            $this->printTiming($calls, $parts);
            $this->assertCount(7, $parts);
            [[$first, $top], [$headAt, $head], [$bodyAt, $body], $fast, $mid, $slow, [$last, $end]] = $parts;
            $this->assertSame('<!DOCTYPE html><html><head>', $top);
            $this->assertSame(implode("\n", array_map(
                fn (string $app): string => "<link rel=\"stylesheet\" href=\"/mfe/{$app}/style.css\" "
                    . "data-mariner-css=\"{$app}\">",
                ['slow', 'fast', 'mid'],
            )), $head);
            $this->assertStringStartsWith('</head><body>', $body);
            $this->assertStringContainsString(
                '<mariner-island name="slow" stream props=\'{"delay":600}\' id="mariner-1">',
                $body,
            );
            $this->assertLessThan(150, $headAt, 'the stylesheets go out before any render');
            $this->assertLessThan(150, $bodyAt, 'the page goes out before any call returns');
            $this->assertStringContainsString('data-mariner-result="fast"', $fast[1]);
            $this->assertStringContainsString('data-mariner-result="mid"', $mid[1]);
            $this->assertStringContainsString('data-mariner-result="slow"', $slow[1]);
            $this->assertGreaterThanOrEqual(190, $fast[0]);
            $this->assertGreaterThanOrEqual(390, $mid[0]);
            $this->assertGreaterThanOrEqual(590, $slow[0]);
            $this->assertLessThan(550, $mid[0], 'mid does not wait for slow');
            $this->assertSame('</body></html>', $end);
        } finally {
            proc_terminate($server);
        }
    }

    /**
     * In order against a real endpoint, the islands fast (200 ms), slow (600 ms) and mid (400 ms) in that order: fast
     * written in its place as it finishes, slow when it does, mid right after slow (it waited, done, behind it)
     */
    #[DataProvider('calls')]
    public function testInOrderEachIslandWaitsForTheIslandsBeforeIt(string $calls): void
    {
        $server = self::start(['node', __DIR__ . '/fixtures/stream-endpoint.mjs', (string) self::PORT], self::PORT);
        try {
            config(['mariner.url' => 'http://127.0.0.1:' . self::PORT . '/_mariner/render', 'mariner.calls' => $calls]);
            $parts = $this->recordParts();
            $page = '<!DOCTYPE html><html><head><title>t</title></head><body><h1>Top</h1>'
                . Mariner::tag('fast', ['delay' => 200]) . '<p>one</p>' . Mariner::tag('slow', ['delay' => 600])
                . '<p>two</p>' . Mariner::tag('mid', ['delay' => 400]) . "\n</body></html>";
            Route::get('/timed', fn () => $page)->middleware('mariner:in-order');

            $parts = $this->sendTimed('/timed', $parts);

            $this->printTiming("in order, {$calls}", $parts);
            $this->assertSame([
                '<!DOCTYPE html><html><head><title>t</title>',
                '<link rel="stylesheet" href="/mfe/fast/style.css" data-mariner-css="fast">' . "\n"
                    . '<link rel="stylesheet" href="/mfe/slow/style.css" data-mariner-css="slow">' . "\n"
                    . '<link rel="stylesheet" href="/mfe/mid/style.css" data-mariner-css="mid">',
                '</head><body><h1>Top</h1>',
                self::inPlace('fast', 'mariner-1', 200),
                '<p>one</p>',
                self::inPlace('slow', 'mariner-2', 600),
                '<p>two</p>',
                self::inPlace('mid', 'mariner-3', 400),
                "\n</body></html>",
            ], array_column($parts, 1));
            $at = array_column($parts, 0);
            $this->assertLessThan(150, $at[2], 'the page up to the first island goes out before any render');
            $this->assertGreaterThanOrEqual(190, $at[3]);
            $this->assertLessThan(450, $at[3], 'fast does not wait for slow');
            $this->assertGreaterThanOrEqual(590, $at[5]);
            $this->assertLessThan(60, $at[7] - $at[5], 'mid, done at 400 ms, right after slow');
        } finally {
            proc_terminate($server);
        }
    }

    /**
     * A start line later than `mariner.stream_head_wait` (100 ms; this one at 300 ms): the page goes on at the wait's
     * end, and the stylesheets are written where the stream is when they come, before the results
     */
    #[DataProvider('orders')]
    public function testALateStartLineIsWrittenWhereTheStreamIs(string $order): void
    {
        $server = self::start(['node', __DIR__ . '/fixtures/stream-endpoint.mjs', (string) self::PORT], self::PORT);
        try {
            config([
                'mariner.url' => 'http://127.0.0.1:' . self::PORT . '/_mariner/render',
                'mariner.stream_head_wait' => 0.1,
            ]);
            $parts = $this->recordParts();
            $page = '<!DOCTYPE html><html><head></head><body>'
                . Mariner::tag('late', ['delay' => 500, 'startDelay' => 300]) . "\n</body></html>";
            Route::get('/late', fn () => $page)->middleware("mariner:{$order}");

            $parts = $this->sendTimed('/late', $parts);

            $this->printTiming("late start, {$order}", $parts);
            $texts = array_column($parts, 1);
            $at = array_column($parts, 0);
            $link = '<link rel="stylesheet" href="/mfe/late/style.css" data-mariner-css="late">';
            $this->assertSame('<!DOCTYPE html><html><head>', $texts[0]);
            $this->assertStringStartsWith('</head><body>', $texts[1]);
            $this->assertGreaterThanOrEqual(95, $at[1], 'the page waited for the start line');
            $this->assertLessThan(250, $at[1], 'then went on without it');
            $this->assertSame($link, $texts[2]);
            $this->assertGreaterThanOrEqual(290, $at[2]);
            $result = $order === 'stream' ? 'data-mariner-result="late"' : '<p>late</p>';
            $this->assertStringContainsString($result, $texts[3]);
            $this->assertGreaterThanOrEqual(490, $at[3]);
        } finally {
            proc_terminate($server);
        }
    }

    /** @return array<string, array{string}> */
    public static function orders(): array
    {
        return ['in any order' => ['stream'], 'in order' => ['in-order']];
    }

    /** @return array<string, array{string}> */
    public static function calls(): array
    {
        return ['one NDJSON call' => ['page'], 'one call per app' => ['app']];
    }

    /** StreamOutput reaches the client part by part through a real server, `output_buffering` on */
    public function testStreamOutputFlushesEachPartToTheClient(): void
    {
        $server = self::start([
            PHP_BINARY, '-d', 'output_buffering=4096', '-S', '127.0.0.1:' . self::OUTPUT_PORT,
            __DIR__ . '/fixtures/stream-output.php',
        ], self::OUTPUT_PORT);
        try {
            $arrivals = [];
            $start = microtime(true);
            $curl = curl_init('http://127.0.0.1:' . self::OUTPUT_PORT . '/');
            curl_setopt($curl, CURLOPT_WRITEFUNCTION, function ($curl, string $data) use (&$arrivals, $start): int {
                $arrivals[] = [(int) round((microtime(true) - $start) * 1000), $data];

                return strlen($data);
            });
            curl_exec($curl);

            $this->assertSame("<p>a</p>\n<p>b</p>\n<p>c</p>\n", implode('', array_column($arrivals, 1)));
            $this->assertCount(3, $arrivals, 'one chunk per part');
            $this->assertLessThan(150, $arrivals[0][0]);
            $this->assertGreaterThanOrEqual(350, $arrivals[2][0] - $arrivals[0][0]);
        } finally {
            proc_terminate($server);
        }
    }

    /**
     * Starts a server and waits for its port; skips the test when it cannot run
     *
     * @param list<string> $command
     *
     * @return resource
     */
    private static function start(array $command, int $port)
    {
        $process = @proc_open($command, [1 => ['file', '/dev/null', 'w'], 2 => ['file', '/dev/null', 'w']], $pipes);
        if (!is_resource($process)) {
            self::markTestSkipped("{$command[0]} cannot run");
        }
        for ($i = 0; $i < 100; $i++) {
            $socket = @fsockopen('127.0.0.1', $port, $code, $message, 0.1);
            if ($socket !== false) {
                fclose($socket);

                return $process;
            }
            if (!proc_get_status($process)['running']) {
                self::markTestSkipped("{$command[0]} did not start a server on {$port}");
            }
            usleep(50000);
        }
        proc_terminate($process);
        self::markTestSkipped("nothing listens on {$port}");
    }

    private function fakeStream(string $body): void
    {
        Http::preventStrayRequests();
        Http::fake([self::URL => self::ndjsonResponse($body)]);
    }

    private static function ndjsonResponse(string $body): \GuzzleHttp\Promise\PromiseInterface
    {
        return Http::response($body, 200, ['Content-Type' => 'application/x-ndjson; charset=utf-8']);
    }

    /** @param array<string, mixed> ...$lines */
    private static function ndjson(array ...$lines): string
    {
        return implode('', array_map(
            fn (array $line): string => json_encode($line, JSON_THROW_ON_ERROR) . "\n",
            $lines,
        ));
    }

    /** @return array<string, mixed> */
    private static function appLine(string $app, string $id, string $head = ''): array
    {
        return [
            'type' => 'app',
            'app' => $app,
            'islands' => [[
                'app' => $app,
                'id' => $id,
                'html' => "<p>{$app}</p>",
                'attributes' => ['src' => "/mfe/{$app}/navigator.js", 'ssr' => ''],
            ]],
            'head' => $head,
            'markup' => self::markup($app, $id),
        ];
    }

    /** @return array<string, mixed> */
    private static function startLine(string $head): array
    {
        return ['type' => 'start', 'head' => $head];
    }

    /** An island of the fixture endpoint's in place, as an in-order page writes it */
    private static function inPlace(string $app, string $id, int $delay): string
    {
        return "<template data-mariner-result=\"{$app}\"><meta name=\"{$app}-state\"></template>"
            . '<mariner-swap hidden></mariner-swap>'
            . "<mariner-island name=\"{$app}\" ssr props='{\"delay\":{$delay}}' id=\"{$id}\" "
            . "src=\"/mfe/{$app}/navigator.js\"><p>{$app}</p></mariner-island><mariner-swap hidden></mariner-swap>";
    }

    /**
     * A StreamOutput that records each part with its time (ms after `sendTimed()` starts sending), not flushing
     *
     * @return \ArrayObject<int, array{int, string}>
     */
    private function recordParts(): \ArrayObject
    {
        $parts = new \ArrayObject();
        $this->app->instance(StreamOutput::class, new class ($parts) extends StreamOutput {
            public float $start = 0.0;

            /** @param \ArrayObject<int, array{int, string}> $parts */
            public function __construct(private readonly \ArrayObject $parts)
            {
                parent::__construct(false);
            }

            public function write(string $part): void
            {
                if ($part !== '') {
                    $this->parts[] = [(int) round((microtime(true) - $this->start) * 1000), $part];
                }
            }
        });

        return $parts;
    }

    /**
     * Gets the page and sends its content, timing each part from the start of the sending
     *
     * @param \ArrayObject<int, array{int, string}> $parts
     *
     * @return list<array{int, string}>
     */
    private function sendTimed(string $url, \ArrayObject $parts): array
    {
        $response = $this->get($url);
        $this->app->make(StreamOutput::class)->start = microtime(true);
        $response->baseResponse->sendContent();

        return array_values($parts->getArrayCopy());
    }

    /** @param list<array{int, string}> $parts */
    private function printTiming(string $label, array $parts): void
    {
        if (getenv('MARINER_STREAM_TIMING')) {
            fwrite(STDERR, "\n{$label}: " . implode(', ', array_map(
                fn (array $part): string => $part[0] . ' ms ' . substr($part[1], 0, 40),
                $parts,
            )));
        }
    }

    /**
     * @param list<string> $cookies
     *
     * @return array<string, mixed>
     */
    private static function endLine(array $cookies = []): array
    {
        return ['type' => 'end', 'context' => 'ctx-1', 'cacheControl' => 'no-store', 'cookies' => $cookies];
    }

    private static function markup(string $app, string $id): string
    {
        return "<template data-mariner-result=\"{$app}\"><template data-mariner-island=\"{$id}\" ssr><p>{$app}</p>"
            . '</template></template><mariner-swap hidden></mariner-swap>';
    }

    /** The shop page streamed: its `ssr` islands `stream` islands, the results before `</body>` */
    private static function streamedShop(string $results): string
    {
        return str_replace(
            [
                '<mariner-island name="catalog" id="catalog-1" ssr props',
                '<mariner-island ssr name="cart">',
                '</body>',
            ],
            [
                '<mariner-island name="catalog" id="catalog-1" stream props',
                '<mariner-island stream name="cart" id="mariner-1">',
                $results . '</body>',
            ],
            self::fixture('shop'),
        );
    }

    private static function fixture(string $name): string
    {
        return (require __DIR__ . '/fixtures/pages.php')[$name];
    }
}
