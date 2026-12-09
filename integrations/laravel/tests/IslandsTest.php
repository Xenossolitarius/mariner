<?php

declare(strict_types=1);

namespace Mariner\Laravel\Tests;

use Mariner\Laravel\Html\Edits;
use Mariner\Laravel\Html\Page;
use PHPUnit\Framework\TestCase;
use UnexpectedValueException;

/** The page parser the middleware reads islands with */
final class IslandsTest extends TestCase
{
    public function testReadsAttributesInAnyOrderAndQuoteStyle(): void
    {
        $page = Page::parse(<<<'HTML'
            <mariner-island props='{"title":"it&#39;s &amp; \&quot;so\&quot; &lt;/b&gt; &eacute;&#x1F600;"}' ID=hero SSR
              loading="visible" name = "catalog" data-empty="" bare></mariner-island>
            HTML);

        $this->assertCount(1, $page->islands);
        $island = $page->islands[0];
        $this->assertSame('catalog', $island->app());
        $this->assertSame('hero', $island->id());
        $this->assertSame('', $island->tag->value('ssr'));
        $this->assertSame('visible', $island->tag->value('loading'));
        $this->assertSame('', $island->tag->value('data-empty'));
        $this->assertSame('', $island->tag->value('bare'));
        $this->assertNull($island->tag->value('src'));
        $this->assertEquals((object) ['title' => 'it\'s & "so" </b> é😀'], $page->props($island));
    }

    public function testKeepsTheFirstOfTwoAttributesOfOneName(): void
    {
        $page = Page::parse('<mariner-island name="first" name="second"></mariner-island>');

        $this->assertSame('first', $page->islands[0]->app());
    }

    public function testFindsPropsInADirectJsonScriptChildOnly(): void
    {
        $page = Page::parse(<<<'HTML'
            <mariner-island name="a" ssr>
              <div><script type="application/json">{"nested":true}</script></div>
              <script type="application/json" data-mariner="cargo">{"cargo":true}</script>
              <img src="x.png"><br/>
              <script type="Application/JSON" data-mariner="props">{"child":1}</script>
              <script type="application/json">{"second":1}</script>
            </mariner-island>
            HTML);

        $this->assertEquals((object) ['child' => 1], $page->props($page->islands[0]));
        $this->assertStringStartsWith('<script type="Application/JSON"', $page->scriptMarkup($page->islands[0]));
        $this->assertStringEndsWith('{"child":1}</script>', $page->scriptMarkup($page->islands[0]));
    }

    public function testTheAttributeWinsOverPropsFromAndTheScript(): void
    {
        $page = Page::parse(<<<'HTML'
            <script type="application/json" id="shared">{"from":"shared"}</script>
            <mariner-island name="a" props='{"from":"attribute"}' props-from="shared">
              <script type="application/json">{"from":"child"}</script>
            </mariner-island>
            <mariner-island name="b" props-from="shared">
              <script type="application/json">{"from":"child"}</script>
            </mariner-island>
            <mariner-island name="c" props-from="missing"></mariner-island>
            HTML);

        $this->assertEquals((object) ['from' => 'attribute'], $page->props($page->islands[0]));
        $this->assertEquals((object) ['from' => 'shared'], $page->props($page->islands[1]));
        $this->expectException(UnexpectedValueException::class);
        $page->props($page->islands[2]);
    }

    public function testPropsThatAreNotAJsonObjectAreRefused(): void
    {
        foreach (["props='[1,2]'", "props='{bad'", "props=''"] as $attribute) {
            $page = Page::parse("<mariner-island name=\"a\" {$attribute}></mariner-island>");
            try {
                $page->props($page->islands[0]);
                $this->fail("{$attribute} was read as props");
            } catch (UnexpectedValueException) {
                $this->addToAssertionCount(1);
            }
        }
    }

    public function testAnIslandWithoutPropsHasNone(): void
    {
        $page = Page::parse('<mariner-island name="a"><p>Loading…</p></mariner-island>');

        $this->assertNull($page->props($page->islands[0]));
    }

    public function testSkipsCommentsRawTextAndAttributeValues(): void
    {
        $page = Page::parse(<<<'HTML'
            <!-- <mariner-island name="commented" ssr></mariner-island> -->
            <script>const tag = '<mariner-island name="scripted" ssr></mariner-island>'</script>
            <textarea><mariner-island name="typed" ssr></mariner-island></textarea>
            <div title="<mariner-island name='quoted' ssr>"></div>
            <!---->
            <mariner-island name="real" ssr></mariner-island>
            HTML);

        $this->assertSame(['real'], array_map(fn ($island) => $island->app(), $page->islands));
    }

    public function testNestedElementsAndIslandsEndWhereTheBrowserEndsThem(): void
    {
        $html = '<mariner-island name="outer"><ul><li>a<li>b</ul>'
            . '<mariner-island name="inner"></mariner-island><p>after</mariner-island><p>out';
        $page = Page::parse($html);

        $this->assertCount(1, $page->islands);
        $this->assertSame('outer', $page->islands[0]->app());
        $this->assertSame(strpos($html, '<p>out'), $page->islands[0]->end);
    }

    public function testAnIslandWithNoEndTagIsNotFound(): void
    {
        $this->assertSame([], Page::parse('<mariner-island name="a" ssr><p>never closed')->islands);
        $this->assertSame([], Page::parse('<mariner-island name="a" ssr')->islands);
    }

    public function testFindsWhereTheHeadEndsAndTheBodyStarts(): void
    {
        $html = "<!DOCTYPE html><html><HEAD><title>a</head></title></HEAD><body class=\"x\">\n<p>";
        $page = Page::parse($html);

        $this->assertSame(strpos($html, '</HEAD>'), $page->headEnd);
        $this->assertSame(strpos($html, "\n<p>"), $page->bodyStart);
    }

    public function testEditsApplyInOnePass(): void
    {
        $edits = new Edits();
        $edits->replace(6, 11, 'there');
        $edits->insert(0, '>> ');
        $edits->insert(11, '!');
        $edits->insert(11, '?');

        $this->assertSame('>> hello there!?', $edits->apply('hello world'));
    }
}
