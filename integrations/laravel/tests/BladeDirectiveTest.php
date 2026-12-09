<?php

declare(strict_types=1);

namespace Mariner\Laravel\Tests;

use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\Blade;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Route;
use InvalidArgumentException;
use Mariner\Laravel\Html\Page;
use Mariner\Laravel\Mariner;

/** `@mariner(…)`: the island tag, escaped as the Islands guide says for an attribute */
final class BladeDirectiveTest extends TestCase
{
    public function testWritesTheIslandTag(): void
    {
        $html = Blade::render(
            "@mariner('catalog', \$props, ['id' => 'catalog-1', 'loading' => 'visible'])",
            ['props' => ['category' => 'boots', 'page' => 2]],
        );

        $this->assertSame(
            '<mariner-island name="catalog" ssr id="catalog-1" loading="visible"'
                . " props='{\"category\":\"boots\",\"page\":2}'></mariner-island>",
            $html,
        );
    }

    public function testEscapesQuotesScriptEndsAmpersandsAndKeepsUnicode(): void
    {
        $props = [
            'quotes' => "\"double\" and 'single'",
            'script' => '</script><script>alert(1)</script><!--',
            'amp' => 'rock & roll &amp; more',
            'unicode' => "é 😀 \u{2028} 中文",
            'nested' => ['list' => [1, 2.0, null, true], 'empty' => []],
        ];

        $html = Blade::render("@mariner('catalog', \$props, ['id' => 'a\"b<c>&d'])", ['props' => $props]);

        $this->assertSame(
            '<mariner-island name="catalog" ssr id="a&quot;b&lt;c&gt;&amp;d" props=\'{'
                . '"quotes":"\"double\" and &#39;single&#39;",'
                . '"script":"&lt;/script&gt;&lt;script&gt;alert(1)&lt;/script&gt;&lt;!--",'
                . '"amp":"rock &amp; roll &amp;amp; more",'
                . '"unicode":"é 😀 \u2028 中文",'
                . '"nested":{"list":[1,2.0,null,true],"empty":[]}'
                . "}'></mariner-island>",
            $html,
        );
        // What the browser (and the middleware) reads back is the data
        $page = Page::parse($html);
        $this->assertSame('a"b<c>&d', $page->islands[0]->id());
        $this->assertEquals(json_decode(json_encode($props)), $page->props($page->islands[0]));
    }

    public function testOptionsSsrFalseNoPropsAndBareAttributes(): void
    {
        $this->assertSame(
            '<mariner-island name="catalog" loading="idle" hidden></mariner-island>',
            Blade::render(
                "@mariner('catalog', null, ['ssr' => false, 'loading' => 'idle', 'hidden' => true, 'x' => false])",
            ),
        );
        $this->assertSame(
            "<mariner-island name=\"catalog\" ssr timeout=\"2000\" props='{}'></mariner-island>",
            Blade::render("@mariner('catalog', [], ['timeout' => 2000])"),
        );
        $this->assertSame(
            '<mariner-island name="catalog" ssr></mariner-island>',
            Blade::render("@mariner('catalog')"),
        );
    }

    public function testTheClientModeLeavesSsrOut(): void
    {
        $client = '<mariner-island name="promo"></mariner-island>';
        $this->assertSame($client, Blade::render("@mariner('promo', null, 'client')"));
        $this->assertSame($client, Blade::render("@mariner('promo', null, ['ssr' => false])"));
        $this->assertSame(
            "<mariner-island name=\"promo\" id=\"promo-1\" loading=\"visible\" props='{\"tone\":\"calm\"}'>"
                . '</mariner-island>',
            Blade::render(
                "@mariner('promo', ['tone' => 'calm'], ['client', 'id' => 'promo-1', 'loading' => 'visible'])",
            ),
        );
        $this->assertSame(
            '<mariner-island name="promo" ssr></mariner-island>',
            Blade::render("@mariner('promo', null, 'ssr')"),
        );
    }

    public function testRefusesAnUnknownMode(): void
    {
        $this->expectException(InvalidArgumentException::class);
        $this->expectExceptionMessage("an island's mode is 'client' or 'ssr', got \"server\"");

        app(Mariner::class)->tag('promo', null, 'server');
    }

    public function testTheMiddlewareLeavesAClientIslandOutOfTheCall(): void
    {
        $this->fakeAnswer(self::answer([self::rendered('catalog', '<ul>boots</ul>', id: 'catalog-1')]));
        Route::get('/shop', fn () => Blade::render(
            "<html><head></head><body>@mariner('catalog', null, ['id' => 'catalog-1'])"
                . "@mariner('promo', null, 'client')</body></html>",
        ))->middleware('mariner');

        $html = $this->get('/shop')->getContent();

        Http::assertSent(fn (Request $request): bool => array_column(self::body($request)['islands'], 'app')
            === ['catalog']);
        $this->assertStringContainsString('<mariner-island name="promo"></mariner-island>', $html);
    }

    public function testTheTagWritesItsOwnNameAndProps(): void
    {
        $this->assertSame(
            "<mariner-island name=\"catalog\" ssr props='{\"a\":1}'></mariner-island>",
            (string) app(Mariner::class)->tag('catalog', (object) ['a' => 1], ['name' => 'other', 'props' => '[]']),
        );
    }

    public function testRefusesAListAsProps(): void
    {
        $this->expectException(InvalidArgumentException::class);

        app(Mariner::class)->tag('catalog', [1, 2]);
    }

    public function testRefusesAnAttributeThatIsNoName(): void
    {
        $this->expectException(InvalidArgumentException::class);

        app(Mariner::class)->tag('catalog', null, ['on"click' => 'x']);
    }

    public function testTheMiddlewareRendersWhatTheDirectiveWrites(): void
    {
        $this->fakeAnswer(self::answer([self::rendered('catalog', '<ul>boots</ul>', id: 'catalog-1')]));
        Route::get('/shop', fn () => Blade::render(
            "<html><head></head><body>@mariner('catalog', ['q' => \"it's\"], ['id' => 'catalog-1'])</body></html>",
        ))->middleware('mariner');

        $html = $this->get('/shop')->getContent();

        Http::assertSent(fn (Request $request): bool => self::body($request)['islands']
            === [['app' => 'catalog', 'props' => ['q' => "it's"], 'id' => 'catalog-1']]);
        $this->assertSame(
            '<html><head></head><body><mariner-island name="catalog" ssr id="catalog-1" props=\'{"q":"it&#39;s"}\''
                . ' src="/mfe/catalog/navigator-v1.js"><ul>boots</ul></mariner-island></body></html>',
            $html,
        );
    }
}
