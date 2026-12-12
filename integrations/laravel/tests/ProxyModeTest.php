<?php

declare(strict_types=1);

namespace Mariner\Laravel\Tests;

use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Route;
use Mariner\Laravel\Facades\Mariner;
use Symfony\Component\HttpFoundation\StreamedResponse;

/**
 * Proxy mode: Mariner stands in front of the site (`sail serve --proxy`) and renders the page's `ssr` islands itself.
 * The middleware makes no call and streams nothing: the islands keep `ssr`, the cargo scripts are written, and the
 * response names the mode (`Mariner-Stream`) and the base (`Mariner-Base`)
 */
final class ProxyModeTest extends TestCase
{
    private const PAGE = '<!doctype html><html><head><title>t</title></head><body>'
        . '<mariner-island name="catalog" id="c1" ssr><p>…</p></mariner-island>'
        . '<mariner-island name="cart" ssr props=\'{"n":1}\'></mariner-island>'
        . '</body></html>';

    private const PROXIED = ['Mariner-Proxy' => '1'];

    protected function setUp(): void
    {
        parent::setUp();
        Http::preventStrayRequests();
        Http::fake();
    }

    public function testLeavesTheIslandsToMarinerWithTheCargoScripts(): void
    {
        Route::get('/shop', function () {
            Mariner::cargo('catalog', ['user' => 'Ada']);

            return self::PAGE;
        })->middleware('mariner');

        $response = $this->get('/shop', self::PROXIED)->assertOk();

        Http::assertNothingSent();
        $html = (string) $response->getContent();
        $script = '<script type="application/json" data-mariner="cargo" data-app="catalog">{"user":"Ada"}</script>';
        $this->assertSame(str_replace('</head>', "{$script}</head>", self::PAGE), $html);
        // Nothing of its own: no mode or base chosen, no seed, the page's cache control
        $this->assertFalse($response->headers->has('Mariner-Stream'));
        $this->assertFalse($response->headers->has('Mariner-Base'));
        $this->assertSame([], $response->headers->getCookies());
        $this->assertFalse($response->headers->hasCacheControlDirective('no-store'));
    }

    public function testNamesTheModeAndTheBaseItWouldHaveUsed(): void
    {
        config(['mariner.stream' => true, 'mariner.base' => '/docs']);
        Route::get('/config', fn () => self::PAGE)->middleware('mariner');
        Route::get('/in-order', fn () => self::PAGE)->middleware('mariner:/shop,in-order');
        Route::get('/buffered', fn () => self::PAGE)->middleware('mariner:buffered');

        $any = $this->get('/config', self::PROXIED)->assertOk();
        $this->assertSame('any-order', $any->headers->get('Mariner-Stream'));
        $this->assertSame('/docs', $any->headers->get('Mariner-Base'));
        // Not streamed here: the page as the route gave it
        $this->assertNotInstanceOf(StreamedResponse::class, $any->baseResponse);
        $this->assertSame(self::PAGE, $any->getContent());

        $inOrder = $this->get('/in-order', self::PROXIED)->assertOk();
        $this->assertSame('in-order', $inOrder->headers->get('Mariner-Stream'));
        $this->assertSame('/shop', $inOrder->headers->get('Mariner-Base'));

        $this->assertSame('buffered', $this->get('/buffered', self::PROXIED)->headers->get('Mariner-Stream'));
        Http::assertNothingSent();
    }

    public function testTellsMarinerThatAnIslandsRedirectIsThePages(): void
    {
        Route::get('/shop', fn () => self::PAGE)->middleware('mariner');
        Route::get('/own', fn () => response(self::PAGE)->header('Mariner-Island-Redirects', '0'))
            ->middleware('mariner');
        Route::get('/json', fn () => response()->json(['ok' => true]))->middleware('mariner');

        $this->assertFalse($this->get('/shop', self::PROXIED)->headers->has('Mariner-Island-Redirects'));
        config(['mariner.island_redirects' => true]);
        $this->assertSame('1', $this->get('/shop', self::PROXIED)->headers->get('Mariner-Island-Redirects'));
        $this->assertSame('0', $this->get('/own', self::PROXIED)->headers->get('Mariner-Island-Redirects'));
        $this->assertFalse($this->get('/json', self::PROXIED)->headers->has('Mariner-Island-Redirects'));
    }

    public function testKeepsTheHeadersTheResponseSetAndLeavesOtherResponsesAlone(): void
    {
        Route::get('/own', fn () => response(self::PAGE)->header('Mariner-Stream', 'buffered'))
            ->middleware('mariner:in-order');
        Route::get('/json', fn () => response()->json(['ok' => true]))->middleware('mariner:in-order');

        $this->assertSame('buffered', $this->get('/own', self::PROXIED)->headers->get('Mariner-Stream'));
        $this->assertFalse($this->get('/json', self::PROXIED)->headers->has('Mariner-Stream'));
    }

    public function testMarinerProxyTurnsItOnForEveryRequest(): void
    {
        config(['mariner.proxy' => true, 'mariner.stream' => 'in-order']);
        Route::get('/shop', fn () => self::PAGE)->middleware('mariner');

        $response = $this->get('/shop')->assertOk();

        Http::assertNothingSent();
        $this->assertSame(self::PAGE, $response->getContent());
        $this->assertSame('in-order', $response->headers->get('Mariner-Stream'));
    }

    public function testIslandWritesTheBareTagWithItsCargoScript(): void
    {
        Route::get('/shop', function () {
            Mariner::cargo('cart', ['n' => 2]);

            return response()->stream(function (): void {
                echo '<!doctype html><html><head></head><body>';
                echo Mariner::island('cart', ['n' => 1], ['id' => 'k1']);
                echo Mariner::island('promo', null, 'client');
                echo '</body></html>';
            });
        })->middleware('mariner');

        $response = $this->get('/shop', self::PROXIED)->assertOk();
        $html = $response->streamedContent();

        Http::assertNothingSent();
        $this->assertSame(
            '<!doctype html><html><head></head><body>'
                . '<script type="application/json" data-mariner="cargo" data-app="cart">{"n":2}</script>'
                . '<mariner-island name="cart" ssr id="k1" props=\'{"n":1}\'></mariner-island>'
                . '<mariner-island name="promo"></mariner-island>'
                . '</body></html>',
            $html,
        );
        // No seed drawn for calls it never makes
        $this->assertSame([], $response->headers->getCookies());
    }
}
