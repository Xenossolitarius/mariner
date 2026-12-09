<?php

declare(strict_types=1);

namespace Mariner\Laravel\Tests;

use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Route;
use Mariner\Laravel\Facades\Mariner;
use Mariner\Laravel\PageRenderer;

/**
 * `mariner.calls` `app`: one call per microfrontend in parallel, merged into the page as one call gives it; the canary
 * seed drawn once per page view for a visitor without one, sent with every call, its cookie set once
 */
final class CallsPerAppTest extends TestCase
{
    private const CATALOG_HEAD = '<link rel="stylesheet" href="/mfe/catalog/style-1.css" data-mariner-css="catalog">';

    private const CART_HEAD = '<script type="application/json" data-mariner="cargo" data-app="cart">{"n":3}</script>';

    private const SEED = '/^[\w-]{16}$/';

    protected function defineEnvironment($app): void
    {
        parent::defineEnvironment($app);
        $app['config']->set('mariner.calls', 'app');
    }

    public function testSendsOneCallPerAppInParallelAndMergesThemAsOneCallForThePage(): void
    {
        $this->fakeApps(cacheControl: ['catalog' => 'no-cache', 'cart' => 'no-store'], cookie: true);
        Route::get('/shop', fn () => self::fixture('shop'))->middleware('mariner');

        $response = $this->get('/shop')->assertOk();

        // One call per app, each with its own islands, the same seed, no context yet
        $calls = array_map(fn (array $call): array => self::body($call[0]), Http::recorded()->all());
        $this->assertSame([['catalog'], ['cart']], array_map(
            fn (array $body): array => array_column($body['islands'], 'app'),
            $calls,
        ));
        $this->assertMatchesRegularExpression(self::SEED, $calls[0]['seed']);
        $this->assertSame($calls[0]['seed'], $calls[1]['seed']);
        $this->assertArrayNotHasKey('context', $calls[0]);

        // Each island in place, the heads in the page's app order before </head>, as one call would put them
        $heads = self::CATALOG_HEAD . "\n" . self::CART_HEAD;
        $this->assertSame(
            str_replace(self::CATALOG_HEAD, $heads, self::fixture('shop-rendered')),
            $response->getContent(),
        );
        // The strictest cache control, and the seed's cookie once
        $this->assertTrue($response->headers->hasCacheControlDirective('no-store'));
        $seeds = array_filter(
            $response->headers->getCookies(),
            fn ($cookie): bool => $cookie->getName() === 'mariner_seed',
        );
        $this->assertCount(1, $seeds);
        $this->assertSame($calls[0]['seed'], array_values($seeds)[0]->getValue());
    }

    public function testAVisitorWithASeedSendsNoneAndTheCookieIsSetOnlyWhenACallReturnsIt(): void
    {
        $this->fakeApps();
        Route::get('/shop', fn () => self::fixture('shop'))->middleware('mariner');

        $response = $this->withHeaders(['Cookie' => 'mariner_seed=abc'])->get('/shop');
        foreach (Http::recorded() as [$request]) {
            $this->assertArrayNotHasKey('seed', self::body($request));
        }
        $this->assertSame([], $response->headers->getCookies());
        $this->flushHeaders();
        $this->app->forgetScopedInstances();

        // A new visitor: a seed sent, but no canary used it, so no cookie
        $response = $this->get('/shop');
        $this->assertArrayHasKey('seed', self::body(Http::recorded()->last()[0]));
        $this->assertSame([], $response->headers->getCookies());
        $this->assertFalse($response->headers->hasCacheControlDirective('no-store'));
    }

    public function testAFailedCallLeavesOnlyItsAppToTheBrowser(): void
    {
        Log::spy();
        $this->fakeApps(fail: 'cart');
        Route::get('/shop', fn () => self::fixture('shop'))->middleware('mariner');

        $html = $this->get('/shop')->assertOk()->getContent();

        $this->assertStringContainsString('src="/mfe/catalog/navigator-v1.js"><ul>boots</ul>', $html);
        $this->assertStringContainsString('<mariner-island name="cart">', $html);
        $this->assertStringContainsString('<p>Loading the cart…</p>', $html);
        $this->assertStringContainsString(self::CATALOG_HEAD . '</head>', $html);
        Log::shouldHaveReceived('warning')->once()->withArgs(fn (string $message, array $context): bool =>
            str_contains($message, 'the render service failed for cart') && $context['apps'] === ['cart']);
    }

    public function testTheNextCallOfThePageViewCarriesEveryCallsContext(): void
    {
        $this->fakeApps();
        Route::get('/shop', fn () => app(PageRenderer::class)->render(self::fixture('shop'), request())
            . Mariner::island('promo'));

        $this->get('/shop')->assertOk();

        $calls = Http::recorded()->all();
        $this->assertCount(3, $calls);
        $last = self::body($calls[2][0]);
        $this->assertSame([['app' => 'promo']], $last['islands']);
        $this->assertSame(['ctx-catalog', 'ctx-cart'], $last['context']);
        $this->assertSame(self::body($calls[0][0])['seed'], $last['seed']);
    }

    public function testOneCallForThePageSendsTheSeedToo(): void
    {
        config(['mariner.calls' => 'page']);
        $this->fakeApps();
        Route::get('/shop', fn () => self::fixture('shop'))->middleware('mariner');

        $this->get('/shop')->assertOk();

        Http::assertSentCount(1);
        $body = self::body(Http::recorded()->first()[0]);
        $this->assertSame(['catalog', 'cart'], array_column($body['islands'], 'app'));
        $this->assertMatchesRegularExpression(self::SEED, $body['seed']);
    }

    public function testAStreamedPageGetsTheSeedItsInlineIslandsRenderWith(): void
    {
        $this->fakeApps(cookie: true);
        Route::middleware(['web', 'mariner'])->get('/stream', fn () => response()->stream(function (): void {
            echo '<html><head></head><body>' . Mariner::island('catalog') . Mariner::island('cart') . '</body></html>';
        }));

        $response = $this->get('/stream');
        $content = $response->streamedContent();

        // The calls ran after the headers went out: the cookie the middleware set is the seed they sent
        $this->assertStringContainsString('<ul>boots</ul>', $content);
        $calls = Http::recorded()->all();
        $this->assertCount(2, $calls);
        $seed = self::body($calls[0][0])['seed'];
        $this->assertSame($seed, self::body($calls[1][0])['seed']);
        $response->assertCookie('mariner_seed', $seed, false);
        $cookie = $response->getCookie('mariner_seed', false);
        $this->assertSame('/', $cookie->getPath());
        $this->assertSame(2592000, $cookie->getMaxAge());
        $this->assertTrue($cookie->isHttpOnly());
        $this->assertFalse($cookie->isSecure());
        $this->assertSame('lax', $cookie->getSameSite());
    }

    public function testAStreamedPageSetsNoSeedForAVisitorWithOneADownloadOrWithoutAService(): void
    {
        $this->fakeApps();
        Route::get('/stream', fn () => response()->stream(fn () => print '<p></p>'))->middleware('mariner');
        Route::get('/file', fn () => response()->streamDownload(fn () => print 'a,b', 'a.csv'))->middleware('mariner');
        $seed = fn ($response) => tap($response->getCookie('mariner_seed', false), fn () =>
            $this->app->forgetScopedInstances());

        $this->assertNotNull($seed($this->get('/stream')));
        $this->assertNull($seed($this->withHeaders(['Cookie' => 'mariner_seed=abc'])->get('/stream')));
        $this->flushHeaders();
        $this->assertNull($seed($this->get('/file')));
        config(['mariner.url' => '']);
        $this->assertNull($seed($this->get('/stream')));
        Http::assertNothingSent();
    }

    /**
     * The service answering each app's call: catalog's and cart's islands and heads, a context per app, the seed's
     * cookie when asked (as a canary that used the call's seed returns it), a 500 for the app that fails
     *
     * @param array<string, string> $cacheControl
     */
    private function fakeApps(array $cacheControl = [], bool $cookie = false, ?string $fail = null): void
    {
        Http::preventStrayRequests();
        Http::fake(function (Request $request) use ($cacheControl, $cookie, $fail) {
            $body = self::body($request);
            $apps = array_column($body['islands'], 'app');
            if (in_array($fail, $apps, true)) {
                return Http::response('Internal Server Error', 500);
            }
            $islands = [];
            $head = [];
            foreach ($apps as $app) {
                $islands[] = match ($app) {
                    'catalog' => self::rendered('catalog', '<ul>boots</ul>', id: 'catalog-1'),
                    'cart' => self::rendered('cart', '<p>3 items</p>'),
                    default => self::rendered($app, "<p>{$app}</p>"),
                };
                $head[] = match ($app) {
                    'catalog' => self::CATALOG_HEAD,
                    'cart' => self::CART_HEAD,
                    default => '',
                };
            }
            $seed = $body['seed'] ?? null;

            return Http::response(self::answer(
                $islands,
                head: implode("\n", array_filter($head)),
                context: 'ctx-' . implode('-', array_unique($apps)),
                cacheControl: count($apps) === 1 ? ($cacheControl[$apps[0]] ?? 'no-cache') : 'no-cache',
                cookies: $cookie && $seed !== null
                    ? ["mariner_seed={$seed}; Max-Age=2592000; Path=/; SameSite=Lax; HttpOnly"]
                    : [],
            ));
        });
    }

    private static function fixture(string $name): string
    {
        return (require __DIR__ . '/fixtures/pages.php')[$name];
    }
}
