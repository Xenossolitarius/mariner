<?php

declare(strict_types=1);

namespace Mariner\Laravel\Tests;

use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Route;
use Illuminate\Support\Facades\Vite;
use Mariner\Laravel\Facades\Mariner;
use PHPUnit\Framework\Attributes\DataProvider;

/** The `mariner` middleware: one call per page, the answer put in, the islands left to the browser on a failure */
final class MiddlewareTest extends TestCase
{
    private const HEAD = '<link rel="stylesheet" href="/mfe/catalog/style-1.css" data-mariner-css="catalog">';

    public function testSendsTheIslandsInOnePostWithTheRequestAndTheNonce(): void
    {
        $this->fakeAnswer(self::shopAnswer());
        Vite::useCspNonce('n0nce');
        Route::get('/shop', fn () => self::page())->middleware('mariner');

        $this->withHeaders([
            'Cookie' => 'mariner_seed=abc; laravel_session=xyz',
            'Mariner-Release' => 'catalog@pr-1',
            'Accept-Language' => 'de',
            'User-Agent' => 'Browser/1.0',
            'X-Other' => 'not forwarded',
        ])->get('/shop?page=2')->assertOk();

        Http::assertSentCount(1);
        Http::assertSent(function (Request $request): bool {
            $this->assertSame(self::URL, $request->url());
            $this->assertSame('POST', $request->method());
            $this->assertSame(['Bearer sekret'], $request->header('Authorization'));
            $this->assertSame(['application/json'], $request->header('Accept'));
            $this->assertSame([
                'islands' => [
                    ['app' => 'catalog', 'props' => ['category' => 'boots'], 'id' => 'catalog-1'],
                    ['app' => 'cart', 'props' => ['currency' => 'EUR']],
                ],
                'request' => [
                    'url' => 'http://localhost/shop?page=2',
                    'headers' => [
                        'cookie' => 'mariner_seed=abc; laravel_session=xyz',
                        'mariner-release' => 'catalog@pr-1',
                        'accept-language' => 'de',
                        'user-agent' => 'Browser/1.0',
                    ],
                ],
                'nonce' => 'n0nce',
            ], self::body($request));

            return true;
        });
    }

    public function testForwardsOnlyTheCookiesConfigured(): void
    {
        config(['mariner.forward_cookies' => ['mariner_seed', 'mariner_release']]);
        $this->fakeAnswer(self::shopAnswer());
        Route::get('/shop', fn () => self::page())->middleware('mariner');

        $this->withHeaders(['Cookie' => 'laravel_session=xyz; mariner_seed=abc; other=1; mariner_release=a@b'])
            ->get('/shop');

        Http::assertSent(fn (Request $request): bool =>
            self::body($request)['request']['headers']['cookie'] === 'mariner_seed=abc; mariner_release=a@b');
    }

    public function testPutsEachIslandHtmlAndAttributesInAndTheHeadBeforeTheHeadEnd(): void
    {
        $this->fakeAnswer(self::shopAnswer());
        Route::get('/shop', fn () => self::page())->middleware('mariner');

        $html = $this->get('/shop')->assertOk()->getContent();

        $this->assertSame(self::fixture('shop-rendered'), $html);
    }

    public function testReadsAttributesInAnyOrderAndQuoteStyle(): void
    {
        $this->fakeAnswer(self::answer([self::rendered('catalog', '<ul>a&amp;b</ul>', id: 'x')]));
        $page = '<main><mariner-island loading=visible props="{&quot;q&quot;:&quot;a&amp;b&quot;}" SSR'
            . " id='x' name=catalog>…</mariner-island></main>";
        Route::get('/odd', fn () => $page)->middleware('mariner');

        $html = $this->get('/odd')->getContent();

        Http::assertSent(fn (Request $request): bool =>
            self::body($request)['islands'] === [['app' => 'catalog', 'props' => ['q' => 'a&b'], 'id' => 'x']]);
        $this->assertSame(
            '<main><mariner-island loading=visible props="{&quot;q&quot;:&quot;a&amp;b&quot;}" ssr'
                . " id='x' name=catalog src=\"/mfe/catalog/navigator-v1.js\"><ul>a&amp;b</ul></mariner-island></main>",
            $html,
        );
    }

    public function testReadsPropsFromTheScriptPropsFromNames(): void
    {
        $this->fakeAnswer(self::answer([self::rendered('catalog', '<ul></ul>')]));
        $page = '<script type="application/json" id="filters">{"size":42}</script>'
            . '<mariner-island name="catalog" ssr props-from="filters"></mariner-island>';
        Route::get('/from', fn () => $page)->middleware('mariner');

        $this->get('/from');

        Http::assertSent(fn (Request $request): bool =>
            self::body($request)['islands'] === [['app' => 'catalog', 'props' => ['size' => 42]]]);
    }

    public function testSendsEmptyPropsAsAnObject(): void
    {
        $this->fakeAnswer(self::answer([self::rendered('catalog', '<ul></ul>')]));
        Route::get('/empty', fn () => "<mariner-island name=\"catalog\" ssr props='{}'></mariner-island>")
            ->middleware('mariner');

        $this->get('/empty');

        Http::assertSent(fn (Request $request): bool => str_contains($request->body(), '"props":{}'));
    }

    public function testAnIslandTheServiceDidNotRenderKeepsItsFallbackWithoutSsr(): void
    {
        Log::spy();
        $this->fakeAnswer(self::answer([
            self::failed('catalog', '/mfe/catalog/navigator-v2.js', 'boom'),
            self::failed('cart', null, 'no server module'),
        ]));
        $page = '<mariner-island name="catalog" src="/old.js" ssr><p>Loading…</p></mariner-island>'
            . '<mariner-island name="cart" ssr src="/cart.js"><p>Loading…</p></mariner-island>';
        Route::get('/failed', fn () => $page)->middleware('mariner');

        $this->assertSame(
            '<mariner-island name="catalog" src="/mfe/catalog/navigator-v2.js"><p>Loading…</p></mariner-island>'
                . '<mariner-island name="cart" src="/cart.js"><p>Loading…</p></mariner-island>',
            $this->get('/failed')->getContent(),
        );
        Log::shouldHaveReceived('warning')->once()->withArgs(fn (string $message): bool =>
            str_contains($message, 'catalog: boom') && str_contains($message, 'cart: no server module'));
    }

    public function testAnIslandWhoseAppRedirectedKeepsItsFallbackWithoutAWarning(): void
    {
        Log::spy();
        $this->fakeAnswer(self::answer([
            self::redirected('orders', '/mfe/orders/navigator-v1.js', 'http://localhost/shop/orders'),
            self::rendered('cart', '<p>3 items</p>'),
        ]));
        $page = '<mariner-island name="orders" ssr><p>Loading…</p></mariner-island>'
            . '<mariner-island name="cart" ssr></mariner-island>';
        Route::get('/shop/gone', fn () => $page)->middleware('mariner');

        $response = $this->get('/shop/gone')->assertOk();

        $this->assertSame(
            '<mariner-island name="orders" src="/mfe/orders/navigator-v1.js"><p>Loading…</p></mariner-island>'
                . '<mariner-island name="cart" ssr src="/mfe/cart/navigator-v1.js"><p>3 items</p></mariner-island>',
            $response->getContent(),
        );
        Log::shouldNotHaveReceived('warning');
        Log::shouldHaveReceived('info')->once()->withArgs(fn (string $message): bool =>
            str_contains($message, 'orders to http://localhost/shop/orders'));
    }

    /** @return array<string, array{string, string|null}> */
    public static function redirects(): array
    {
        return [
            'a path of the site' => ['http://localhost/login?next=1#form', '/login?next=1#form'],
            'another site' => ['https://id.test/in?a=1', 'https://id.test/in?a=1'],
            'another port' => ['http://localhost:81/in', 'http://localhost:81/in'],
            'slashes another host could be read from' => ['http://localhost//evil.test/x', '/evil.test/x'],
            'no page' => ['javascript:alert(1)', null],
            'the page itself' => ['http://localhost/shop/gone?a=1#top', null],
        ];
    }

    #[DataProvider('redirects')]
    public function testAnIslandsRedirectIsThePagesWhenAskedFor(string $target, ?string $location): void
    {
        Log::spy();
        config(['mariner.island_redirects' => true]);
        $answer = self::answer([
            self::rendered('cart', '<p>3 items</p>'),
            self::redirected('orders', '/mfe/orders/navigator-v1.js', $target),
        ]);
        $answer['cookies'] = ['mariner_seed=s33d; Path=/; SameSite=Lax; HttpOnly'];
        $this->fakeAnswer($answer);
        $page = '<mariner-island name="cart" ssr></mariner-island><mariner-island name="orders" ssr></mariner-island>';
        Route::get('/shop/gone', fn () => response($page)
            ->header('ETag', '"page"')
            ->header('Cache-Control', 'public, max-age=60')
            ->cookie('basket', '1'))->middleware('mariner');

        $response = $this->get('/shop/gone?a=1');

        if ($location === null) {
            $response->assertOk()->assertHeaderMissing('Location');
            $this->assertStringContainsString('<p>3 items</p>', (string) $response->getContent());
            Log::shouldHaveReceived('info')->once();

            return;
        }
        $response->assertStatus(302);
        $this->assertSame($location, $response->headers->get('Location'));
        $this->assertSame('', $response->getContent());
        $this->assertTrue($response->headers->hasCacheControlDirective('no-store'));
        $this->assertFalse($response->headers->hasCacheControlDirective('max-age'));
        $this->assertFalse($response->headers->has('ETag'));
        $this->assertNotNull($response->getCookie('basket', false));
        $this->assertSame('s33d', $response->getCookie('mariner_seed', false)?->getValue());
        Log::shouldNotHaveReceived('warning');
        Log::shouldNotHaveReceived('info');
    }

    public function testTheFirstIslandsRedirectInPageOrderWinsInEveryCallsMode(): void
    {
        config(['mariner.island_redirects' => '1', 'mariner.calls' => 'app']);
        Http::preventStrayRequests();
        Http::fake([self::URL => fn (\Illuminate\Http\Client\Request $request) => Http::response(self::answer(array_map(
            fn (array $island): array => self::redirected($island['app'], '/x.js', "http://localhost/{$island['id']}"),
            self::body($request)['islands'],
        )))]);
        // cart's call comes first, then orders': the page's first island of them is cart's, its second orders'
        Route::get('/shop', fn () => '<mariner-island name="cart" id="one" ssr></mariner-island>'
            . '<mariner-island name="orders" id="two" ssr></mariner-island>'
            . '<mariner-island name="cart" id="three" ssr></mariner-island>')->middleware('mariner');

        $this->assertSame('/one', $this->get('/shop')->assertStatus(302)->headers->get('Location'));
        Http::assertSentCount(2);
    }

    public function testSendsThePageBaseConfiguredOrTheRoutesOwn(): void
    {
        config(['mariner.base' => ' /shop ']);
        Http::preventStrayRequests();
        Http::fake([self::URL => Http::response(self::shopAnswer())]);
        Route::get('/shop/boots', fn () => self::page())->middleware('mariner');
        Route::get('/docs/intro', fn () => self::page())->middleware('mariner:/docs');

        $this->get('/shop/boots')->assertOk();
        $this->get('/docs/intro')->assertOk();
        config(['mariner.base' => null]);
        $this->get('/shop/boots')->assertOk();

        $calls = Http::recorded();
        $this->assertCount(3, $calls);
        $this->assertSame('/shop', self::body($calls[0][0])['base']);
        $this->assertSame('/docs', self::body($calls[1][0])['base']);
        $this->assertArrayNotHasKey('base', self::body($calls[2][0]));
    }

    public function testABaseThatIsNoPathLeavesThePageToTheBrowserWithOneWarning(): void
    {
        Log::spy();
        config(['mariner.base' => 'shop']);
        Http::fake();
        Route::get('/shop', fn () => self::page())->middleware('mariner');

        $html = $this->get('/shop')->assertOk()->getContent();

        Http::assertNothingSent();
        $this->assertStringNotContainsString(' ssr', $html);
        Log::shouldHaveReceived('warning')->once()->withArgs(fn (string $message): bool =>
            str_contains($message, 'the page base shop is not a path starting with /'));
    }

    public function testSetsTheCookiesUnencryptedAndNoStore(): void
    {
        $this->fakeAnswer(self::answer(
            [self::rendered('catalog', '<ul></ul>', id: 'catalog-1'), self::rendered('cart', '<p></p>')],
            cacheControl: 'no-store',
            cookies: ['mariner_seed=s33d; Max-Age=2592000; Path=/; SameSite=Lax; HttpOnly'],
        ));
        Route::middleware(['web', 'mariner'])->get('/shop', fn () => response(self::page())->cookie('other', 'x'));

        $response = $this->get('/shop');

        // The page's own cookies are encrypted as usual, Mariner's seed is not
        $response->assertCookie('other', 'x');
        $this->assertNotSame('x', $response->getCookie('other', false)->getValue());
        $response->assertCookie('mariner_seed', 's33d', false);
        $cookie = $response->getCookie('mariner_seed', false);
        $this->assertSame('/', $cookie->getPath());
        $this->assertSame(2592000, $cookie->getMaxAge());
        $this->assertTrue($cookie->isHttpOnly());
        $this->assertSame('lax', $cookie->getSameSite());
        $this->assertTrue($response->headers->hasCacheControlDirective('no-store'));
        $this->assertTrue($response->headers->hasCacheControlDirective('private'));
        $this->assertFalse($response->headers->hasCacheControlDirective('public'));
    }

    public function testKeepsThePageCachingWhenTheServiceSaysNoCache(): void
    {
        $this->fakeAnswer(self::shopAnswer());
        Route::get('/shop', fn () => response(self::page())->header('Cache-Control', 'public, max-age=60'))
            ->middleware('mariner');

        $response = $this->get('/shop');

        $this->assertSame('max-age=60, public', $response->headers->get('Cache-Control'));
        $this->assertSame([], $response->headers->getCookies());
    }

    public function testDropsTheContentLengthOfThePageBefore(): void
    {
        $this->fakeAnswer(self::shopAnswer());
        Route::get('/shop', fn () => response(self::page())->header('Content-Length', (string) strlen(self::page())))
            ->middleware('mariner');

        $this->assertFalse($this->get('/shop')->headers->has('Content-Length'));
    }

    /**
     * @return array<string, array{string}>
     */
    public static function untouched(): array
    {
        return [
            'JSON' => ['json'],
            'plain text' => ['text'],
            'not found' => ['404'],
            'a redirect' => ['redirect'],
            'streamed' => ['stream'],
            'a download' => ['download'],
            'gzipped' => ['gzip'],
        ];
    }

    #[DataProvider('untouched')]
    public function testLeavesOtherResponsesAlone(string $kind): void
    {
        Http::fake();
        Route::get('/other', fn () => match ($kind) {
            'json' => response()->json(['html' => self::page()]),
            'text' => response(self::page(), 200, ['Content-Type' => 'text/plain']),
            '404' => response(self::page(), 404),
            'redirect' => response(self::page(), 302, ['Location' => '/']),
            'stream' => response()->stream(function (): void {
                echo self::page();
            }),
            'download' => response()->streamDownload(function (): void {
                echo self::page();
            }, 'page.html', ['Content-Type' => 'text/html']),
            'gzip' => response(self::page(), 200, ['Content-Encoding' => 'gzip']),
        })->middleware('mariner');

        $response = $this->get('/other');

        Http::assertNothingSent();
        match ($kind) {
            'json' => $this->assertSame(self::page(), $response->json('html')),
            'stream', 'download' => $this->assertSame(self::page(), $response->streamedContent()),
            default => $this->assertSame(self::page(), $response->getContent()),
        };
    }

    public function testAHeadRequestMakesNoCall(): void
    {
        Http::fake();
        Route::get('/shop', fn () => self::page())->middleware('mariner');

        $this->call('HEAD', '/shop')->assertOk();

        Http::assertNothingSent();
    }

    public function testAPageWithoutSsrIslandsMakesNoCall(): void
    {
        Http::fake();
        $page = '<html><body><mariner-island name="promo"></mariner-island>'
            . '<mariner-island name="x" ssr data-mariner-rendered><p>done</p></mariner-island>'
            . '<!-- <mariner-island name="c" ssr></mariner-island> --></body></html>';
        Route::get('/plain', fn () => $page)->middleware('mariner');
        Route::get('/none', fn () => '<html><body><p>No islands</p></body></html>')->middleware('mariner');

        $this->assertSame($page, $this->get('/plain')->getContent());
        $this->assertSame('<html><body><p>No islands</p></body></html>', $this->get('/none')->getContent());
        Http::assertNothingSent();
    }

    /**
     * @return array<string, array{string}>
     */
    public static function failures(): array
    {
        return [
            'a timeout' => ['timeout'],
            'no connection' => ['refused'],
            'a 500' => ['500'],
            'a 401' => ['401'],
            'bad JSON' => ['bad json'],
            'another JSON' => ['shape'],
        ];
    }

    #[DataProvider('failures')]
    public function testAFailedCallLeavesThePageToTheBrowserWithOneWarning(string $failure): void
    {
        Log::spy();
        Http::fake([self::URL => match ($failure) {
            'timeout' => Http::failedConnection('cURL error 28: Operation timed out after 1500 milliseconds'),
            'refused' => Http::failedConnection('cURL error 7: Failed to connect'),
            '500' => Http::response('Internal Server Error', 500),
            '401' => Http::response(['error' => 'unauthorized'], 401),
            'bad json' => Http::response('<html>not JSON', 200),
            'shape' => Http::response(['islands' => [self::rendered('catalog', '<ul></ul>')]]),
        }]);
        Route::get('/shop', fn () => self::page())->middleware('mariner');

        $response = $this->get('/shop')->assertOk();

        // The page as it was, but its islands mount in the browser instead of hydrating their fallbacks
        $this->assertSame(
            str_replace([' ssr props', '<mariner-island ssr name'], [' props', '<mariner-island name'], self::page()),
            $response->getContent(),
        );
        $this->assertSame([], $response->headers->getCookies());
        Log::shouldHaveReceived('warning')->once()->withArgs(fn (string $message, array $context): bool =>
            str_contains($message, 'the render service failed') && $context['apps'] === ['catalog', 'cart']);
    }

    public function testWithoutARenderServiceIslandsRenderInTheBrowserSilently(): void
    {
        config(['mariner.url' => null]);
        Log::spy();
        Http::fake();
        Route::get('/shop', fn () => self::page())->middleware('mariner');

        $html = $this->get('/shop')->getContent();

        $this->assertStringNotContainsString(' ssr', $html);
        Http::assertNothingSent();
        Log::shouldNotHaveReceived('warning');
    }

    public function testAnIslandWithBadPropsIsNotSent(): void
    {
        Log::spy();
        $this->fakeAnswer(self::answer([self::rendered('cart', '<p>1</p>')]));
        $page = "<mariner-island name=\"catalog\" ssr props='{bad'><p>a</p></mariner-island>"
            . '<mariner-island name="cart" ssr></mariner-island>';
        Route::get('/bad', fn () => $page)->middleware('mariner');

        $html = $this->get('/bad')->getContent();

        Http::assertSent(fn (Request $request): bool => self::body($request)['islands'] === [['app' => 'cart']]);
        $this->assertSame(
            "<mariner-island name=\"catalog\" props='{bad'><p>a</p></mariner-island>"
                . '<mariner-island name="cart" ssr src="/mfe/cart/navigator-v1.js"><p>1</p></mariner-island>',
            $html,
        );
        Log::shouldHaveReceived('warning')->once()->withArgs(fn (string $message): bool =>
            str_contains($message, 'catalog (the props attribute is not JSON'));
    }

    public function testPutsTheHeadAfterTheBodyTagOrBeforeTheFirstIslandWithoutAHead(): void
    {
        $this->fakeAnswer(self::answer([self::rendered('catalog', '<ul></ul>')], head: self::HEAD));
        Route::get('/body', fn () => '<body class="x"><mariner-island name="catalog" ssr></mariner-island>')
            ->middleware('mariner');
        Route::get('/fragment', fn () => '<div><mariner-island name="catalog" ssr></mariner-island></div>')
            ->middleware('mariner');

        $body = $this->get('/body')->getContent();
        $fragment = $this->get('/fragment')->getContent();

        $this->assertStringStartsWith('<body class="x">' . self::HEAD . '<mariner-island', $body);
        $this->assertStringStartsWith('<div>' . self::HEAD . '<mariner-island', $fragment);
    }

    public function testCarriesTheContextOfIslandsRenderedInlineBefore(): void
    {
        Http::preventStrayRequests();
        Http::fakeSequence(self::URL)
            ->push(self::answer([self::rendered('cart', '<p>inline</p>')], context: 'ctx-inline'))
            ->push(self::shopAnswer());
        Route::get('/both', function () {
            $cart = Mariner::island('cart');

            return str_replace('<mariner-island name="promo">', $cart . '<mariner-island name="promo">', self::page());
        })->middleware('mariner');

        $html = $this->get('/both')->getContent();

        $calls = Http::recorded();
        $this->assertCount(2, $calls);
        $this->assertArrayNotHasKey('context', self::body($calls[0][0]));
        $this->assertSame('ctx-inline', self::body($calls[1][0])['context']);
        $this->assertCount(2, self::body($calls[1][0])['islands']);
        $this->assertStringContainsString('<p>inline</p>', $html);
    }

    /** The shop page: two ssr islands (props from an attribute and from a script) and one without ssr */
    private static function page(): string
    {
        return self::fixture('shop');
    }

    private static function fixture(string $name): string
    {
        return (require __DIR__ . '/fixtures/pages.php')[$name];
    }

    /**
     * The answer for the shop page: both islands rendered, the catalog's CSS in the head
     *
     * @return array<string, mixed>
     */
    private static function shopAnswer(): array
    {
        return self::answer(
            [self::rendered('catalog', '<ul>boots</ul>', id: 'catalog-1'), self::rendered('cart', '<p>3 items</p>')],
            head: self::HEAD,
        );
    }
}
