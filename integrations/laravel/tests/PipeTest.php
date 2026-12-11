<?php

declare(strict_types=1);

namespace Mariner\Laravel\Tests;

use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Route;
use Illuminate\Support\Facades\Vite;
use Mariner\Laravel\Facades\Mariner;
use Mariner\Laravel\StreamOutput;
use PHPUnit\Framework\Attributes\DataProvider;
use Symfony\Component\HttpFoundation\StreamedResponse;

/**
 * The pipe form (`mariner.form` `pipe`): the page goes to the page endpoint as it is, the answer is the page. With
 * Laravel's fakes here; through a real connection in PipeEndpointTest
 */
final class PipeTest extends TestCase
{
    private const PAGE_URL = 'https://mariner.test/mfe/_mariner/page';

    /** What a fake endpoint answers: the page with something to see that it is the answer */
    private const RENDERED = '<!DOCTYPE html><html><head></head><body><p>rendered</p></body></html>';

    private const SEED_COOKIE = 'mariner_seed=s33d; Max-Age=2592000; Path=/; SameSite=Lax; HttpOnly';

    protected function defineEnvironment($app): void
    {
        parent::defineEnvironment($app);
        $app['config']->set('mariner.form', 'pipe');
    }

    public function testSendsThePageAsItIsWithTheCallsMetadataAsHeaders(): void
    {
        $this->fakePage();
        Vite::useCspNonce('n0nce');
        Route::get('/shop', fn () => self::fixture('shop'))->middleware('mariner');

        $this->withHeaders([
            'Cookie' => 'mariner_seed=abc; laravel_session=xyz',
            'Mariner-Release' => 'catalog@pr-1',
            'Accept-Language' => 'de',
            'User-Agent' => 'Browser/1.0',
            'X-Other' => 'not forwarded',
        ])->get('/shop?page=2')->assertOk();

        Http::assertSentCount(1);
        Http::assertSent(function (Request $request): bool {
            $this->assertSame(self::PAGE_URL, $request->url());
            $this->assertSame('POST', $request->method());
            $this->assertSame(['text/html; charset=utf-8'], $request->header('Content-Type'));
            $this->assertSame(['text/html'], $request->header('Accept'));
            $this->assertSame(['Bearer sekret'], $request->header('Authorization'));
            $this->assertSame(['http://localhost/shop?page=2'], $request->header('Mariner-Url'));
            $this->assertSame(['mariner_seed=abc; laravel_session=xyz'], $request->header('Cookie'));
            $this->assertSame(['catalog@pr-1'], $request->header('Mariner-Release'));
            $this->assertSame(['de'], $request->header('Accept-Language'));
            $this->assertSame(['Browser/1.0'], $request->header('User-Agent'));
            $this->assertFalse($request->hasHeader('X-Other'));
            $this->assertSame(['no-cache, private'], $request->header('Mariner-Page-Cache-Control'));
            // Laravel's Vite nonce, as a policy Mariner reads it from
            $this->assertSame(["script-src 'nonce-n0nce'"], $request->header('Mariner-Page-Content-Security-Policy'));
            $this->assertFalse($request->hasHeader('Mariner-Page-Vary'));
            $this->assertFalse($request->hasHeader('Mariner-Stream'));
            $this->assertFalse($request->hasHeader('Mariner-Base'));
            $this->assertSame(self::fixture('shop'), $request->body());

            return true;
        });
    }

    public function testTheAnswerIsThePageWithItsCacheControlVaryAndCookies(): void
    {
        Log::spy();
        $this->fakePage(self::RENDERED, [
            'Cache-Control' => 'no-store, private',
            'Vary' => 'Accept-Language, Cookie',
            'Set-Cookie' => self::SEED_COOKIE,
            'Mariner-Island-Errors' => '[{"app":"cart","error":"boom"},{"app":"catalog","id":"c-1","error":"no"}]',
        ]);
        Route::get('/shop', fn () => response(self::fixture('shop'))
            ->header('Vary', 'Accept-Language')
            ->header('Content-Security-Policy', "script-src 'nonce-p0licy'"))->middleware('mariner');

        $response = $this->get('/shop')->assertOk();

        $this->assertSame(self::RENDERED, $response->getContent());
        $this->assertTrue($response->headers->hasCacheControlDirective('no-store'));
        $this->assertSame(['Accept-Language', 'Cookie'], $response->getVary());
        $this->assertSame('s33d', $response->getCookie('mariner_seed', false)?->getValue());
        $this->assertFalse($response->headers->has('Mariner-Island-Errors'));
        Http::assertSent(fn (Request $request): bool =>
            $request->header('Mariner-Page-Vary') === ['Accept-Language']
            && $request->header('Mariner-Page-Content-Security-Policy') === ["script-src 'nonce-p0licy'"]);
        Log::shouldHaveReceived('warning')->once()->withArgs(fn (string $message): bool =>
            $message === 'Mariner: islands the page endpoint could not render, left to the browser: cart: boom; '
                . 'catalog (c-1): no');
    }

    public function testAnEmptyUserAgentWhenNoneIsForwarded(): void
    {
        config(['mariner.forward_headers' => ['cookie']]);
        $this->fakePage();
        Route::get('/shop', fn () => self::fixture('shop'))->middleware('mariner');

        $this->withHeaders(['User-Agent' => 'Browser/1.0'])->get('/shop');

        // Guzzle's own would be taken for the visitor's
        Http::assertSent(fn (Request $request): bool => $request->header('User-Agent') === ['']);
    }

    /** @return array<string, array{string, string|bool, string|null}> */
    public static function modes(): array
    {
        return [
            'mariner:stream' => ['mariner:stream', false, 'any-order'],
            'mariner:in-order' => ['mariner:in-order', false, 'in-order'],
            'the config in any order' => ['mariner', true, 'any-order'],
            'the config in order' => ['mariner', 'in-order', 'in-order'],
            'mariner:buffered over the config' => ['mariner:buffered', true, null],
        ];
    }

    #[DataProvider('modes')]
    public function testTheRouteOrTheConfigChoosesTheMode(string $middleware, string|bool $config, ?string $mode): void
    {
        config(['mariner.stream' => $config]);
        $this->fakePage(self::RENDERED, $mode === null ? [] : [
            'Cache-Control' => 'no-store, private',
            'X-Accel-Buffering' => 'no',
            'Set-Cookie' => self::SEED_COOKIE,
        ]);
        Route::get('/shop', fn () => self::fixture('shop'))->middleware($middleware);

        $response = $this->get('/shop')->assertOk();

        Http::assertSent(fn (Request $request): bool =>
            $request->header('Mariner-Stream') === ($mode === null ? [] : [$mode]));
        if ($mode === null) {
            $this->assertNotInstanceOf(StreamedResponse::class, $response->baseResponse);
            $this->assertSame(self::RENDERED, $response->getContent());

            return;
        }
        // Streamed: the answer's headers before the first byte, the page as it arrives
        $this->assertInstanceOf(StreamedResponse::class, $response->baseResponse);
        $this->assertTrue($response->headers->hasCacheControlDirective('no-store'));
        $this->assertTrue($response->headers->hasCacheControlDirective('private'));
        $this->assertSame('no', $response->headers->get('X-Accel-Buffering'));
        $this->assertFalse($response->headers->has('Content-Length'));
        $this->assertSame('s33d', $response->getCookie('mariner_seed', false)?->getValue());
        $this->assertSame(self::RENDERED, $response->streamedContent());
    }

    public function testTheRoutesPageBaseGoesAlong(): void
    {
        $this->fakePage();
        Route::get('/docs/intro', fn () => self::fixture('shop'))->middleware('mariner:/docs');

        $this->get('/docs/intro');

        Http::assertSent(fn (Request $request): bool => $request->header('Mariner-Base') === ['/docs']);
    }

    public function testPhpCompressingItsOutputSendsAStreamedPageBuffered(): void
    {
        Log::spy();
        $this->app->instance(StreamOutput::class, new class () extends StreamOutput {
            public function compressed(): bool
            {
                return true;
            }
        });
        $this->fakePage();
        Route::get('/shop', fn () => self::fixture('shop'))->middleware('mariner:stream');

        $response = $this->get('/shop')->assertOk();

        $this->assertNotInstanceOf(StreamedResponse::class, $response->baseResponse);
        Http::assertSent(fn (Request $request): bool => !$request->hasHeader('Mariner-Stream'));
        Log::shouldHaveReceived('warning')->once()->withArgs(fn (string $message): bool =>
            str_contains($message, 'renders buffered'));
    }

    /** @return array<string, array{\Closure(): mixed, string}> */
    public static function failures(): array
    {
        return [
            'an error status' => [
                fn () => Http::response(['error' => 'Mariner-Url: no'], 400),
                'the page endpoint answered 400: Mariner-Url: no',
            ],
            'no connection' => [fn () => Http::failedConnection('refused'), 'no answer or no connection: refused'],
            'an answer that is no page' => [
                fn () => Http::response(['html' => '…']),
                'the answer is not a page (Content-Type: application/json)',
            ],
            'an empty answer' => [
                fn () => Http::response('', 200, ['Content-Type' => 'text/html']),
                'the answer is empty',
            ],
        ];
    }

    #[DataProvider('failures')]
    public function testAFailedCallSendsThePageAsProxyModeMakesItWithoutSsr(\Closure $answer, string $why): void
    {
        Log::spy();
        Http::preventStrayRequests();
        Http::fake([self::PAGE_URL => $answer()]);
        Route::get('/shop', function () {
            Mariner::cargo('cart', ['items' => 3]);

            return self::fixture('shop');
        })->middleware('mariner:stream');

        $response = $this->get('/shop')->assertOk();

        // The page posted (its cargo script before </head>), its islands without `ssr`: they mount in the browser
        $this->assertNotInstanceOf(StreamedResponse::class, $response->baseResponse);
        $script = '<script type="application/json" data-mariner="cargo" data-app="cart">{"items":3}</script>';
        foreach (Http::recorded() as [$request]) {
            $this->assertSame(str_replace('</head>', $script . '</head>', self::fixture('shop')), $request->body());
        }
        $this->assertSame(str_replace(
            ['</head>', ' ssr props', '<mariner-island ssr name="cart">'],
            [$script . '</head>', ' props', '<mariner-island name="cart">'],
            self::fixture('shop'),
        ), $response->getContent());
        $this->assertSame([], $response->headers->getCookies());
        Log::shouldHaveReceived('warning')->once()->withArgs(fn (string $message, array $context): bool =>
            $message === "Mariner: the page endpoint failed, the page's islands render in the browser: {$why}"
            && $context === ['url' => self::PAGE_URL]);
    }

    public function testARenderUrlThatIsNoRenderEndpointMakesNoCall(): void
    {
        Log::spy();
        config(['mariner.url' => 'https://mariner.test/mfe/other']);
        Http::preventStrayRequests();
        Http::fake();
        Route::get('/shop', fn () => self::fixture('shop'))->middleware('mariner');

        $html = $this->get('/shop')->assertOk()->getContent();

        Http::assertNothingSent();
        $this->assertStringNotContainsString(' ssr', $html);
        Log::shouldHaveReceived('warning')->once()->withArgs(fn (string $message): bool =>
            str_contains($message, 'MARINER_RENDER_URL does not end with /render'));
    }

    public function testAPageBaseThatIsNoPathMakesNoCall(): void
    {
        Log::spy();
        Http::preventStrayRequests();
        Http::fake();
        Route::get('/shop', fn () => self::fixture('shop'))->middleware('mariner:docs');

        $html = $this->get('/shop')->assertOk()->getContent();

        Http::assertNothingSent();
        $this->assertStringNotContainsString(' ssr', $html);
        Log::shouldHaveReceived('warning')->once()->withArgs(fn (string $message): bool =>
            str_contains($message, 'the page base docs is not a path'));
    }

    public function testThePageUrlIsTheRenderUrlsSibling(): void
    {
        config(['mariner.url' => 'https://mariner.test/mfe/_mariner/render/']);
        $this->fakePage();
        Route::get('/shop', fn () => self::fixture('shop'))->middleware('mariner');

        $this->get('/shop');

        Http::assertSent(fn (Request $request): bool => $request->url() === self::PAGE_URL);
    }

    public function testAPageWithoutAnSsrIslandMakesNoCallAndGetsItsCargo(): void
    {
        Http::preventStrayRequests();
        Http::fake();
        $page = '<html><head></head><body><mariner-island name="promo" props=\'{"a":" ssr "}\'>'
            . '<p>…</p></mariner-island></body></html>';
        Route::get('/promo', function () use ($page) {
            Mariner::cargo('promo', 1);

            return $page;
        })->middleware('mariner');

        $html = $this->get('/promo')->assertOk()->getContent();

        Http::assertNothingSent();
        $this->assertSame(str_replace(
            '</head>',
            '<script type="application/json" data-mariner="cargo" data-app="promo">1</script></head>',
            $page,
        ), $html);
    }

    public function testAPageViewThatCalledTheRenderServiceKeepsTheRenderForm(): void
    {
        Http::preventStrayRequests();
        Http::fake([
            self::URL => Http::sequence()
                ->push(self::answer([self::rendered('cart', '<p>3 items</p>')]))
                ->push(self::answer([self::rendered('catalog', '<ul>boots</ul>', id: 'catalog-1')])),
        ]);
        Route::get('/shop', fn () => Mariner::island('cart')
            . '<mariner-island name="catalog" id="catalog-1" ssr props=\'{}\'></mariner-island>')
            ->middleware('mariner');

        $html = $this->get('/shop')->assertOk()->getContent();

        // Its context goes with the middleware's call: the pipe carries none
        Http::assertSentCount(2);
        Http::assertNotSent(fn (Request $request): bool => $request->url() === self::PAGE_URL);
        $this->assertStringContainsString('<ul>boots</ul>', $html);
    }

    public function testAPageInAnotherCharsetKeepsTheRenderForm(): void
    {
        $this->fakeAnswer(self::answer([self::rendered('catalog', '<ul></ul>')]));
        Route::get('/shop', fn () => response('<mariner-island name="catalog" ssr></mariner-island>')
            ->header('Content-Type', 'text/html; charset=ISO-8859-1'))->middleware('mariner');

        $this->get('/shop')->assertOk();

        Http::assertSent(fn (Request $request): bool => $request->url() === self::URL);
    }

    public function testRenderIsTheDefaultAndAnotherFormWarns(): void
    {
        Log::spy();
        config(['mariner.form' => 'nope']);
        $this->fakeAnswer(self::answer([self::rendered('catalog', '<ul></ul>')]));
        Route::get('/shop', fn () => '<mariner-island name="catalog" ssr></mariner-island>')->middleware('mariner');

        $this->get('/shop')->assertOk();

        Http::assertSent(fn (Request $request): bool => $request->url() === self::URL);
        Log::shouldHaveReceived('warning')->withArgs(fn (string $message): bool =>
            str_contains($message, 'mariner.form (MARINER_PAGE_FORM) is pipe or render, not nope'));
    }

    public function testProxyModeIsUnchanged(): void
    {
        Http::preventStrayRequests();
        Http::fake();
        Route::get('/shop', fn () => self::fixture('shop'))->middleware('mariner:in-order');

        $response = $this->withHeaders(['Mariner-Proxy' => '1'])->get('/shop')->assertOk();

        Http::assertNothingSent();
        $this->assertSame(self::fixture('shop'), $response->getContent());
        $this->assertSame('in-order', $response->headers->get('Mariner-Stream'));
    }

    public function testAResponseThatIsNoPageIsLeftAlone(): void
    {
        Http::preventStrayRequests();
        Http::fake();
        Route::get('/data', fn () => response()->json(['html' => '<mariner-island ssr name="x">']))
            ->middleware('mariner');
        Route::get('/gone', fn () => response(self::fixture('shop'), 404))->middleware('mariner');

        $this->get('/data')->assertOk();
        $this->get('/gone')->assertNotFound();

        Http::assertNothingSent();
    }

    /** @param array<string, string> $headers */
    private function fakePage(string $body = self::RENDERED, array $headers = []): void
    {
        Http::preventStrayRequests();
        Http::fake([self::PAGE_URL => Http::response($body, 200, ['Content-Type' => 'text/html; charset=utf-8']
            + $headers)]);
    }

    private static function fixture(string $name): string
    {
        return (require __DIR__ . '/fixtures/pages.php')[$name];
    }
}
