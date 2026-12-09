<?php

declare(strict_types=1);

namespace Mariner\Laravel\Tests;

use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Route;
use Illuminate\Support\Facades\Vite;
use InvalidArgumentException;
use Mariner\Laravel\Facades\Mariner;
use Mariner\Laravel\PageView;

/**
 * `Mariner::cargo()`: each app's cargo sent with the calls that have its islands (only theirs), and one cargo script
 * per app in the page: the answer's, else the middleware's (before `</head>`; streamed, by the end of the body for an
 * app with `ssr` islands) or `Mariner::island()`'s
 */
final class CargoTest extends TestCase
{
    private const PAGE = '<!doctype html><html><head><title>t</title></head><body>'
        . '<mariner-island name="catalog" id="c1" ssr><p>…</p></mariner-island>'
        . '<mariner-island name="cart" ssr><p>…</p></mariner-island>'
        . '</body></html>';

    private const REFUSED = "cart cannot take the call's cargo: its cargo is built into its code (cargo mode build); "
        . "a call's cargo needs cargo mode page, runtime or inline";

    public function testSendsEachCallItsAppsCargoAndEmbedsWhatNoAnswerBrought(): void
    {
        $this->fakeAnswer(self::answer(
            [
                self::rendered('catalog', '<ul></ul>', id: 'c1'),
                self::failed('cart', '/mfe/cart/navigator-v1.js', self::REFUSED),
            ],
            head: self::script('catalog', '{"user":"Ada"}'),
            cacheControl: 'no-store',
        ));
        Route::get('/shop', function () {
            Mariner::cargo('catalog', ['user' => 'Ada']);
            Mariner::cargo(['cart' => ['n' => 1], 'promo' => null]);
            // A later value replaces the earlier one
            Mariner::cargo('cart', ['n' => 2]);

            return self::PAGE;
        })->middleware('mariner');

        $response = $this->get('/shop')->assertOk();

        // Only the call's apps: promo has no island
        Http::assertSentCount(1);
        Http::assertSent(fn (Request $request): bool =>
            self::body($request)['cargo'] === ['catalog' => ['user' => 'Ada'], 'cart' => ['n' => 2]]);
        $html = (string) $response->getContent();
        // The answer's script for catalog; the middleware's for cart (refused) and promo (no island), once each
        $this->assertStringContainsString(
            self::script('catalog', '{"user":"Ada"}') . self::script('cart', '{"n":2}') . self::script('promo', 'null')
                . '</head>',
            $html,
        );
        foreach (['catalog', 'cart', 'promo'] as $app) {
            $this->assertSame(1, substr_count($html, "data-app=\"{$app}\""), $app);
        }
        $this->assertTrue($response->headers->hasCacheControlDirective('no-store'));
    }

    public function testOneCallPerAppSendsEachItsOwnAppsCargo(): void
    {
        config(['mariner.calls' => 'app']);
        Http::preventStrayRequests();
        Http::fake(function (Request $request) {
            $app = self::body($request)['islands'][0]['app'];

            return Http::response(self::answer(
                [self::rendered($app, "<p>{$app}</p>")],
                head: self::script($app, json_encode(self::body($request)['cargo'][$app], JSON_THROW_ON_ERROR)),
            ));
        });
        Route::get('/shop', function () {
            Mariner::cargo(['catalog' => ['a' => 1], 'cart' => ['b' => 2]]);

            return self::PAGE;
        })->middleware('mariner');

        $html = (string) $this->get('/shop')->getContent();

        $sent = array_map(fn (array $call): array => self::body($call[0])['cargo'], Http::recorded()->all());
        $this->assertSame([['catalog' => ['a' => 1]], ['cart' => ['b' => 2]]], $sent);
        $this->assertSame(1, substr_count($html, 'data-app="catalog"'));
        $this->assertSame(1, substr_count($html, 'data-app="cart"'));
    }

    public function testAPageWithoutSsrIslandsGetsTheScriptsWithTheNonceEscapedAndNoCall(): void
    {
        Http::preventStrayRequests();
        Http::fake();
        Vite::useCspNonce('n0nce');
        Route::get('/client', function () {
            $note = "</script><b>\u{2028}\u{2029}&é";
            Mariner::cargo('catalog', ['note' => $note, 'list' => [], 'map' => new \stdClass()]);

            return '<html><head></head><body><mariner-island name="catalog"></mariner-island></body></html>';
        })->middleware('mariner');

        $html = (string) $this->get('/client')->getContent();

        Http::assertNothingSent();
        $this->assertSame(
            '<html><head><script type="application/json" data-mariner="cargo" data-app="catalog" nonce="n0nce">'
                . '{"note":"\u003c/script>\u003cb>\u2028\u2029&é","list":[],"map":{}}</script></head><body>'
                . '<mariner-island name="catalog"></mariner-island></body></html>',
            $html,
        );
    }

    public function testWithoutAHeadTheScriptGoesBeforeTheFirstIslandAndWithoutARenderServiceToo(): void
    {
        config(['mariner.url' => '']);
        Http::preventStrayRequests();
        Http::fake();
        Route::get('/bare', function () {
            Mariner::cargo('catalog', 7);

            return '<main><mariner-island name="catalog" ssr></mariner-island></main>';
        })->middleware('mariner');

        $this->assertSame(
            '<main>' . self::script('catalog', '7') . '<mariner-island name="catalog"></mariner-island></main>',
            $this->get('/bare')->getContent(),
        );
        Http::assertNothingSent();
    }

    public function testRefusesWhatIsNoAppsNameOrNoJson(): void
    {
        foreach (
            [
                fn () => Mariner::cargo('', 1),
                fn () => Mariner::cargo('two words', 1),
                fn () => Mariner::cargo(['catalog', 'cart']),
                fn () => Mariner::cargo('catalog', NAN),
                fn () => Mariner::cargo('catalog', fopen('php://memory', 'r')),
            ] as $i => $call
        ) {
            try {
                $call();
                $this->fail("call {$i} should have thrown");
            } catch (InvalidArgumentException $error) {
                $this->assertStringStartsWith('Mariner: ', $error->getMessage());
            }
        }
        $this->assertSame([], app(PageView::class)->cargo());
    }

    public function testTheInlineHelperSendsTheCargoAndWritesAScriptOnlyWhereTheAnswerHasNone(): void
    {
        Http::preventStrayRequests();
        Http::fakeSequence(self::URL)
            ->push(self::answer([self::rendered('catalog', '<ul></ul>')], head: self::script('catalog', '{"a":1}')))
            ->push(self::answer([self::failed('cart', '/mfe/cart/navigator-v1.js', self::REFUSED)], context: 'ctx-2'))
            ->push(self::answer([self::failed('cart', '/mfe/cart/navigator-v1.js', self::REFUSED)], context: 'ctx-3'));
        Mariner::cargo(['catalog' => ['a' => 1], 'cart' => ['b' => 2]]);

        $catalog = (string) Mariner::island('catalog');
        $cart = (string) Mariner::island('cart');
        $again = (string) Mariner::island('cart');

        $calls = Http::recorded();
        $this->assertSame(['catalog' => ['a' => 1]], self::body($calls[0][0])['cargo']);
        $this->assertSame(['cart' => ['b' => 2]], self::body($calls[1][0])['cargo']);
        // The answer brought catalog's; the helper writes cart's before its first island, once
        $this->assertStringStartsWith(self::script('catalog', '{"a":1}') . '<mariner-island', $catalog);
        $this->assertSame(1, substr_count($catalog, 'data-mariner="cargo"'));
        $this->assertStringStartsWith(self::script('cart', '{"b":2}') . '<mariner-island name="cart"', $cart);
        $this->assertStringNotContainsString('data-mariner="cargo"', $again);
    }

    public function testStreamedTheScriptsComeWithTheStartLinesOrBeforeTheBodyEnds(): void
    {
        $catalogHead = self::script('catalog', '{"a":1}');
        $this->fakeStream(
            ['type' => 'start', 'head' => '<link rel="stylesheet" href="/mfe/catalog/style.css">'],
            [
                'type' => 'app',
                'app' => 'catalog',
                'islands' => [
                    ['app' => 'catalog', 'id' => 'c1', 'html' => '<ul></ul>', 'attributes' => ['ssr' => '']],
                ],
                'head' => $catalogHead,
                'markup' => "<template data-mariner-result=\"catalog\">{$catalogHead}</template>"
                    . '<mariner-swap hidden></mariner-swap>',
            ],
            [
                'type' => 'app',
                'app' => 'cart',
                'islands' => [['app' => 'cart', 'id' => 'mariner-1', 'attributes' => [], 'error' => self::REFUSED]],
                'head' => '',
                'markup' => '<template data-mariner-result="cart"></template><mariner-swap hidden></mariner-swap>',
            ],
            ['type' => 'end', 'context' => 'ctx-1', 'cacheControl' => 'no-store', 'cookies' => []],
        );
        Route::get('/shop', function () {
            Mariner::cargo(['catalog' => ['a' => 1], 'cart' => ['b' => 2], 'promo' => 'p']);

            return self::PAGE;
        })->middleware('mariner:stream');

        $html = $this->get('/shop')->streamedContent();

        $this->assertSame(
            ['catalog' => ['a' => 1], 'cart' => ['b' => 2]],
            self::body(Http::recorded()->first()[0])['cargo'],
        );
        // promo (no island) with the start line before </head>, cart's (refused) before </body>, catalog's in its
        // result
        $this->assertStringContainsString(
            '<link rel="stylesheet" href="/mfe/catalog/style.css">' . self::script('promo', '"p"') . '</head>',
            $html,
        );
        $this->assertStringContainsString(
            '<mariner-swap hidden></mariner-swap>' . self::script('cart', '{"b":2}') . '</body></html>',
            $html,
        );
        foreach (['catalog', 'cart', 'promo'] as $app) {
            $this->assertSame(1, substr_count($html, "data-mariner=\"cargo\" data-app=\"{$app}\""), $app);
        }
    }

    public function testStreamedInOrderTheScriptsNoLineBroughtComeBeforeTheBodyEnds(): void
    {
        $this->fakeStream(
            [
                'type' => 'app',
                'app' => 'catalog',
                'islands' => [['app' => 'catalog', 'id' => 'c1', 'attributes' => [], 'error' => 'boom']],
                'head' => '',
                'markup' => '',
            ],
            [
                'type' => 'app',
                'app' => 'cart',
                'islands' => [
                    ['app' => 'cart', 'id' => 'mariner-1', 'html' => '<p>2</p>', 'attributes' => ['ssr' => '']],
                ],
                'head' => self::script('cart', '{"b":2}'),
                'markup' => '',
            ],
            ['type' => 'end', 'context' => 'ctx-1', 'cacheControl' => 'no-store', 'cookies' => []],
        );
        Route::get('/shop', function () {
            Mariner::cargo(['catalog' => ['a' => 1], 'cart' => ['b' => 2]]);

            return self::PAGE;
        })->middleware('mariner:in-order');

        $html = $this->get('/shop')->streamedContent();

        // cart's in its result template, before its island; catalog's (its render failed) before </body>
        $this->assertStringContainsString(
            '<template data-mariner-result="cart">' . self::script('cart', '{"b":2}') . '</template>',
            $html,
        );
        $this->assertStringEndsWith(
            '<mariner-swap hidden></mariner-swap>' . self::script('catalog', '{"a":1}') . '</body></html>',
            $html,
        );
        $this->assertSame(1, substr_count($html, 'data-mariner="cargo" data-app="catalog"'));
        $this->assertSame(1, substr_count($html, 'data-mariner="cargo" data-app="cart"'));
    }

    /** An app's cargo script, as the service and the package write it */
    private static function script(string $app, string $json): string
    {
        return "<script type=\"application/json\" data-mariner=\"cargo\" data-app=\"{$app}\">{$json}</script>";
    }

    /** @param array<string, mixed> ...$lines */
    private function fakeStream(array ...$lines): void
    {
        Http::preventStrayRequests();
        Http::fake([self::URL => Http::response(
            implode('', array_map(fn (array $line): string => json_encode($line, JSON_THROW_ON_ERROR) . "\n", $lines)),
            200,
            ['Content-Type' => 'application/x-ndjson; charset=utf-8'],
        )]);
    }
}
