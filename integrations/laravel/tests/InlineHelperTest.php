<?php

declare(strict_types=1);

namespace Mariner\Laravel\Tests;

use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Route;
use Mariner\Laravel\Facades\Mariner;

/** `Mariner::island()`: one call per island, the page view's context carried from call to call */
final class InlineHelperTest extends TestCase
{
    private const CSS = '<link rel="stylesheet" href="/mfe/catalog/style-1.css" data-mariner-css="catalog">';

    public function testRendersEachIslandNowCarryingTheContext(): void
    {
        Http::preventStrayRequests();
        Http::fakeSequence(self::URL)
            ->push(self::answer([self::rendered('catalog', '<ul>boots</ul>', id: 'c1')], head: self::CSS))
            ->push(self::answer([self::rendered('catalog', '<ul>hats</ul>', id: 'c2')], context: 'ctx-2'))
            ->push(self::answer([self::rendered('cart', '<p>1</p>')], context: 'ctx-3'));

        $first = (string) Mariner::island('catalog', ['category' => 'boots'], ['id' => 'c1', 'loading' => 'visible']);
        $second = (string) Mariner::island('catalog', [], ['id' => 'c2']);
        $third = (string) Mariner::island('cart');

        $this->assertSame(
            self::CSS . '<mariner-island name="catalog" ssr src="/mfe/catalog/navigator-v1.js" id="c1"'
                . " loading=\"visible\" data-mariner-rendered props='{\"category\":\"boots\"}'>"
                . '<ul>boots</ul></mariner-island>',
            $first,
        );
        $this->assertSame(
            '<mariner-island name="catalog" ssr src="/mfe/catalog/navigator-v1.js" id="c2" data-mariner-rendered'
                . " props='{}'><ul>hats</ul></mariner-island>",
            $second,
        );
        $this->assertStringStartsWith('<mariner-island name="cart" ssr', $third);

        $calls = Http::recorded();
        $this->assertCount(3, $calls);
        $this->assertSame(
            [['app' => 'catalog', 'props' => ['category' => 'boots'], 'id' => 'c1']],
            self::body($calls[0][0])['islands'],
        );
        $this->assertArrayNotHasKey('context', self::body($calls[0][0]));
        $this->assertSame('ctx-1', self::body($calls[1][0])['context']);
        $this->assertStringContainsString('"props":{}', $calls[1][0]->body());
        $this->assertSame('ctx-2', self::body($calls[2][0])['context']);
        $this->assertSame([['app' => 'cart']], self::body($calls[2][0])['islands']);
    }

    public function testAFailedCallGivesTheIslandWithoutSsrAndOneWarning(): void
    {
        Log::spy();
        Http::fake([self::URL => Http::failedConnection('cURL error 28: Operation timed out')]);

        $html = (string) Mariner::island('catalog', ['a' => 1], ['id' => 'c1']);

        $this->assertSame("<mariner-island name=\"catalog\" id=\"c1\" props='{\"a\":1}'></mariner-island>", $html);
        Log::shouldHaveReceived('warning')->once()->withArgs(fn (string $message): bool =>
            str_contains($message, 'the island catalog renders in the browser') && str_contains($message, 'timed out'));
    }

    public function testAnIslandTheServiceDidNotRenderGetsItsSrcWithoutSsr(): void
    {
        Log::spy();
        $this->fakeAnswer(self::answer([
            self::failed('catalog', '/mfe/catalog/navigator-v2.js', 'boom'),
        ], head: '<script type="application/json" data-mariner="cargo" data-app="catalog">{"n":1}</script>'));

        $html = (string) Mariner::island('catalog');

        $this->assertSame(
            '<script type="application/json" data-mariner="cargo" data-app="catalog">{"n":1}</script>'
                . '<mariner-island name="catalog" src="/mfe/catalog/navigator-v2.js"></mariner-island>',
            $html,
        );
        Log::shouldHaveReceived('warning')->once();
    }

    public function testSendsThePageBaseConfiguredOrTheCallsOwn(): void
    {
        config(['mariner.base' => '/shop']);
        Http::preventStrayRequests();
        Http::fake([self::URL => Http::response(self::answer([self::rendered('catalog', '<ul></ul>')]))]);

        $first = (string) Mariner::island('catalog');
        $second = (string) Mariner::island('catalog', null, ['base' => '/docs']);
        Mariner::island('catalog', null, ['base' => '']);

        $calls = Http::recorded();
        $this->assertSame('/shop', self::body($calls[0][0])['base']);
        $this->assertSame('/docs', self::body($calls[1][0])['base']);
        $this->assertArrayNotHasKey('base', self::body($calls[2][0]));
        $this->assertStringNotContainsString('base=', $first . $second);
    }

    public function testAnIslandWhoseAppRedirectedGetsItsSrcWithoutSsrOrAWarning(): void
    {
        Log::spy();
        $this->fakeAnswer(self::answer([
            self::redirected('orders', '/mfe/orders/navigator-v1.js', 'http://localhost/orders'),
        ]));

        $this->assertSame(
            '<mariner-island name="orders" src="/mfe/orders/navigator-v1.js"></mariner-island>',
            (string) Mariner::island('orders'),
        );
        Log::shouldNotHaveReceived('warning');
        Log::shouldHaveReceived('info')->once()->withArgs(fn (string $message): bool =>
            str_contains($message, 'orders redirected to http://localhost/orders'));
    }

    public function testWithoutARenderServiceOrWithSsrFalseNothingIsAsked(): void
    {
        Http::fake();

        $this->assertSame(
            '<mariner-island name="catalog" id="c1"></mariner-island>',
            (string) Mariner::island('catalog', null, ['id' => 'c1', 'ssr' => false]),
        );
        $this->assertSame(
            '<mariner-island name="catalog" id="c2"></mariner-island>',
            (string) Mariner::island('catalog', null, ['client', 'id' => 'c2']),
        );
        $this->assertSame(
            '<mariner-island name="catalog"></mariner-island>',
            (string) Mariner::island('catalog', null, 'client'),
        );
        config(['mariner.url' => '']);
        $this->assertSame('<mariner-island name="catalog"></mariner-island>', (string) Mariner::island('catalog'));
        Http::assertNothingSent();
    }

    public function testStreamedTheIslandGoesOutAsTheStreamWritesIt(): void
    {
        $this->fakeAnswer(self::answer([self::rendered('catalog', '<ul>boots</ul>')], head: self::CSS));
        Route::get('/stream', fn () => response()->stream(function (): void {
            echo '<html><head></head><body>';
            echo Mariner::island('catalog');
            echo '</body></html>';
        }))->middleware('mariner');

        $content = $this->get('/stream')->streamedContent();

        $this->assertSame(
            '<html><head></head><body>' . self::CSS . '<mariner-island name="catalog" ssr'
                . ' src="/mfe/catalog/navigator-v1.js" data-mariner-rendered><ul>boots</ul></mariner-island>'
                . '</body></html>',
            $content,
        );
        Http::assertSentCount(1);
    }

    public function testTheMiddlewareSetsTheCookiesAndNoStoreOfCallsMadeBeforeTheResponse(): void
    {
        $this->fakeAnswer(self::answer(
            [self::rendered('catalog', '<ul></ul>')],
            cacheControl: 'no-store',
            cookies: ['mariner_seed=s33d; Max-Age=2592000; Path=/; SameSite=Lax; HttpOnly'],
        ));
        Route::get('/stream', function () {
            $island = Mariner::island('catalog');

            return response()->stream(function () use ($island): void {
                echo $island;
            });
        })->middleware('mariner');

        $response = $this->get('/stream');

        $response->assertCookie('mariner_seed', 's33d', false);
        $this->assertTrue($response->headers->hasCacheControlDirective('no-store'));
    }

    public function testTheMiddlewareLeavesIslandsTheHelperRendered(): void
    {
        $this->fakeAnswer(self::answer([self::rendered('catalog', '<ul></ul>')]));
        Route::get('/page', fn () => '<html><head></head><body>' . Mariner::island('catalog') . '</body></html>')
            ->middleware('mariner');

        $this->get('/page')->assertSee('data-mariner-rendered', false);

        Http::assertSentCount(1);
    }
}
