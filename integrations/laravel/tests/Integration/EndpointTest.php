<?php

declare(strict_types=1);

namespace Mariner\Laravel\Tests\Integration;

use Illuminate\Http\Client\Events\RequestSending;
use Illuminate\Support\Facades\Blade;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Route;
use Mariner\Laravel\Facades\Mariner;
use Mariner\Laravel\Html\Page;
use Mariner\Laravel\Tests\TestCase;
use PHPUnit\Framework\Attributes\DataProvider;
use Symfony\Component\HttpFoundation\StreamedResponse;

/**
 * Against a real render service, only when MARINER_RENDER_URL names one (nothing is started here). For the
 * playground's ssr fleet built and served from the repo's root:
 *
 *   node packages/mariner/bin/index.mjs build -f ssr --rootBase laravel-it
 *   SAIL_RENDER_SECRET=… node packages/mariner/bin/index.mjs serve --render --rootBase laravel-it --port 4950
 *   (in integrations/laravel)
 *   MARINER_RENDER_URL=http://localhost:4950/laravel-it/_mariner/render MARINER_RENDER_SECRET=… composer test
 *
 * MARINER_RENDER_APPS names the apps to render (default tides,logbook), each with no props. Over a Unix socket:
 * `serve --render --socket <path>` (no port), and MARINER_RENDER_SOCKET=<path> with
 * MARINER_RENDER_URL=http://localhost/laravel-it/_mariner/render.
 */
final class EndpointTest extends TestCase
{
    protected function setUp(): void
    {
        if ((string) getenv('MARINER_RENDER_URL') === '') {
            $this->markTestSkipped('MARINER_RENDER_URL names no render service');
        }
        parent::setUp();
    }

    protected function defineEnvironment($app): void
    {
        parent::defineEnvironment($app);
        $app['config']->set('mariner.url', getenv('MARINER_RENDER_URL'));
        $app['config']->set('mariner.socket', getenv('MARINER_RENDER_SOCKET') ?: null);
        $app['config']->set('mariner.secret', getenv('MARINER_RENDER_SECRET') ?: null);
        $app['config']->set('mariner.timeout', (float) (getenv('MARINER_RENDER_TIMEOUT') ?: 5));
        // sail dev gives its start line once the apps' navigators are imported: seconds for the first page
        $app['config']->set('mariner.stream_head_wait', (float) (getenv('MARINER_RENDER_TIMEOUT') ?: 5));
    }

    public function testTheMiddlewareRendersEveryIslandOfAPage(): void
    {
        Log::spy();
        $apps = self::apps();
        $islands = implode('', array_map(
            fn (string $app): string => "@mariner('{$app}', [], ['id' => '{$app}-1'])",
            $apps,
        ));
        Route::get('/page', fn () => Blade::render("<html><head><title>t</title></head><body>{$islands}</body></html>"))
            ->middleware('mariner');

        $response = $this->get('/page')->assertOk();

        Log::shouldNotHaveReceived('warning');
        $html = (string) $response->getContent();
        $page = Page::parse($html);
        $this->assertCount(count($apps), $page->islands);
        foreach ($page->islands as $i => $island) {
            $this->assertSame($apps[$i], $island->app());
            $this->assertTrue($island->tag->has('ssr'), "{$apps[$i]} rendered");
            $this->assertMatchesRegularExpression(
                '~/' . preg_quote($apps[$i], '~') . '/[^"]+\.js~',
                $island->tag->value('src') ?? '',
            );
            $content = substr($html, $island->tag->end, $island->contentEnd - $island->tag->end);
            $this->assertNotSame('', trim($content), "{$apps[$i]}'s server HTML");
        }
        $this->assertLessThan(strpos($html, '<body>'), strpos($html, '</head>'));
    }

    /** Streamed mode: the page with `stream` islands, then each app's result (its server HTML) before `</body>` */
    #[DataProvider('calls')]
    public function testStreamedModeAppendsEachAppsResult(string $calls): void
    {
        Log::spy();
        config(['mariner.calls' => $calls]);
        $apps = self::apps();
        $islands = implode('', array_map(fn (string $app): string => "@mariner('{$app}')", $apps));
        $page = "<html><head><title>t</title></head><body>{$islands}</body></html>";
        Route::get('/streamed', fn () => Blade::render($page))->middleware('mariner:stream');

        $response = $this->get('/streamed')->assertOk();
        $this->assertInstanceOf(StreamedResponse::class, $response->baseResponse);
        $this->assertTrue($response->headers->hasCacheControlDirective('no-store'));
        $html = $response->streamedContent();

        Log::shouldNotHaveReceived('warning');
        $body = strpos($html, '</body>');
        foreach ($apps as $i => $app) {
            $id = 'mariner-' . ($i + 1);
            $this->assertStringContainsString(
                "<mariner-island name=\"{$app}\" stream id=\"{$id}\"></mariner-island>",
                $html,
            );
            $result = strpos($html, "<template data-mariner-result=\"{$app}\">");
            $this->assertNotFalse($result, "{$app}'s result");
            $this->assertLessThan($body, $result);
            $this->assertMatchesRegularExpression(
                '~<template data-mariner-island="' . $id . '" src="[^"]*/' . preg_quote($app, '~')
                    . '/[^"]+" ssr>.+?</template>~s',
                $html,
                "{$app}'s server HTML",
            );
        }
        $this->assertSame(count($apps), substr_count($html, '<mariner-swap hidden></mariner-swap>'));
        $this->assertStringEndsWith('</body></html>', $html);
        self::assertEarlyHead($html, $apps);
    }

    /**
     * Streamed in order: each island in its place with its server HTML (`ssr`, its pinned `src`, no `stream`), its
     * app's head part before it, a bare marker after it; the early head before `</head>`
     */
    #[DataProvider('calls')]
    public function testStreamedInOrderWritesEachIslandInItsPlace(string $calls): void
    {
        Log::spy();
        config(['mariner.calls' => $calls]);
        $apps = self::apps();
        $islands = implode('<hr>', array_map(fn (string $app): string => "@mariner('{$app}')", $apps));
        $page = "<html><head><title>t</title></head><body>{$islands}</body></html>";
        Route::get('/in-order', fn () => Blade::render($page))->middleware('mariner:in-order');

        $response = $this->get('/in-order')->assertOk();
        $this->assertInstanceOf(StreamedResponse::class, $response->baseResponse);
        $this->assertTrue($response->headers->hasCacheControlDirective('no-store'));
        $html = $response->streamedContent();

        Log::shouldNotHaveReceived('warning');
        $this->assertStringNotContainsString(' stream', $html);
        $page = Page::parse($html);
        $this->assertCount(count($apps), $page->islands);
        $previous = 0;
        foreach ($page->islands as $i => $island) {
            $app = $apps[$i];
            $this->assertSame($app, $island->app());
            $this->assertSame('mariner-' . ($i + 1), $island->id());
            $this->assertTrue($island->tag->has('ssr'), "{$app} rendered");
            $this->assertMatchesRegularExpression(
                '~/' . preg_quote($app, '~') . '/[^"]+\.js~',
                $island->tag->value('src') ?? '',
            );
            $content = substr($html, $island->tag->end, $island->contentEnd - $island->tag->end);
            $this->assertNotSame('', trim($content), "{$app}'s server HTML");
            $this->assertStringStartsWith('<mariner-swap hidden></mariner-swap>', substr($html, $island->end));
            // Its head part (its cargo, its state) between the island before it and itself
            $template = strpos($html, "<template data-mariner-result=\"{$app}\">", $previous);
            $this->assertNotFalse($template, "{$app}'s head part");
            $this->assertLessThan($island->tag->start, $template);
            $previous = $island->end;
        }
        $this->assertStringEndsWith('</body></html>', $html);
        self::assertEarlyHead($html, $apps);
    }

    /** @return array<string, array{string}> */
    public static function calls(): array
    {
        return ['one call' => ['page'], 'one call per app' => ['app']];
    }

    public function testOneCallPerAppGivesThePageOneCallGives(): void
    {
        Log::spy();
        $bodies = [];
        Event::listen(RequestSending::class, function (RequestSending $event) use (&$bodies): void {
            $bodies[] = json_decode($event->request->body(), true);
        });
        $apps = self::apps();
        $islands = implode('', array_map(
            fn (string $app): string => "@mariner('{$app}', [], ['id' => '{$app}-1'])",
            $apps,
        ));
        Route::get('/page', fn () => Blade::render("<html><head><title>t</title></head><body>{$islands}</body></html>"))
            ->middleware('mariner');

        $one = (string) $this->get('/page')->assertOk()->getContent();
        $this->app->forgetScopedInstances();
        config(['mariner.calls' => 'app']);
        $split = (string) $this->get('/page')->assertOk()->getContent();

        Log::shouldNotHaveReceived('warning');
        $this->assertCount(1 + count($apps), $bodies);
        $this->assertSame($apps, array_map(
            fn (array $body): string => $body['islands'][0]['app'],
            array_slice($bodies, 1),
        ));
        $this->assertSame(count($apps), count(array_filter(
            Page::parse($split)->islands,
            fn ($island): bool => $island->tag->has('ssr'),
        )));
        // The same page, byte for byte but for the numbers the cargo draws per run (its time and run count)
        $this->assertSame(preg_replace('/\d+/', '0', $one), preg_replace('/\d+/', '0', $split));
    }

    public function testTheInlineHelperGivesEachAppHeadPartOncePerPageView(): void
    {
        Log::spy();
        $app = self::apps()[0];

        $first = (string) Mariner::island($app, [], ['id' => "{$app}-1"]);
        $second = (string) Mariner::island($app, [], ['id' => "{$app}-2"]);

        Log::shouldNotHaveReceived('warning');
        $this->assertStringContainsString('data-mariner-rendered', $first);
        $this->assertStringContainsString("id=\"{$app}-2\"", $second);
        // The context the first call returned says the app's CSS and cargo are on the page already
        $this->assertStringStartsWith('<mariner-island', $second);
        $this->assertSame(
            Page::parse($first)->islands[0]->tag->value('src'),
            Page::parse($second)->islands[0]->tag->value('src'),
        );
    }

    public function testAPageBaseIsSent(): void
    {
        Log::spy();
        config(['mariner.base' => '/laravel-page']);
        $app = self::apps()[0];

        $html = (string) Mariner::island($app, [], ['id' => "{$app}-1"]);

        Log::shouldNotHaveReceived('warning');
        $this->assertStringContainsString('data-mariner-rendered', $html);
    }

    /**
     * The pipe form, buffered: the page Mariner's page endpoint renders is the page the render form makes (but for
     * the numbers the cargo draws per run)
     */
    public function testThePipeGivesThePageTheRenderFormGives(): void
    {
        Log::spy();
        $islands = implode('', array_map(
            fn (string $app): string => "@mariner('{$app}', [], ['id' => '{$app}-1'])",
            self::apps(),
        ));
        Route::get('/page', fn () => Blade::render("<html><head><title>t</title></head><body>{$islands}</body></html>"))
            ->middleware('mariner');

        $first = $this->get('/page')->assertOk();
        $rendered = (string) $first->getContent();
        $this->app->forgetScopedInstances();
        config(['mariner.form' => 'pipe']);
        $response = $this->get('/page')->assertOk();
        $piped = (string) $response->getContent();

        Log::shouldNotHaveReceived('warning');
        $this->assertSame(preg_replace('/\d+/', '0', $rendered), preg_replace('/\d+/', '0', $piped));
        // A seed's cookie when the service set one for the render form (a canary on)
        $this->assertSame(
            $first->getCookie('mariner_seed', false) === null,
            $response->getCookie('mariner_seed', false) === null,
        );
    }

    /**
     * The pipe form, streamed in each order: Mariner's streamed page (its early head before the first island, where
     * Mariner in front writes it)
     */
    #[DataProvider('orders')]
    public function testThePipeStreamsThePage(string $order): void
    {
        Log::spy();
        config(['mariner.form' => 'pipe']);
        $apps = self::apps();
        $islands = implode('<hr>', array_map(fn (string $app): string => "@mariner('{$app}')", $apps));
        $page = "<html><head><title>t</title></head><body>{$islands}</body></html>";
        Route::get('/piped', fn () => Blade::render($page))->middleware("mariner:{$order}");

        $response = $this->get('/piped')->assertOk();
        $this->assertInstanceOf(StreamedResponse::class, $response->baseResponse);
        $this->assertTrue($response->headers->hasCacheControlDirective('no-store'));
        $this->assertSame('no', $response->headers->get('X-Accel-Buffering'));
        // (The seed's cookie: `sail serve`'s for a new visitor; `sail dev` has no releases, so no seed)
        $html = $response->streamedContent();

        Log::shouldNotHaveReceived('warning');
        $this->assertStringEndsWith('</body></html>', $html);
        // Mariner's early head (each app's stylesheet and module) before the app's first island, once
        foreach ($apps as $app) {
            preg_match('~<mariner-island[^>]*name="' . preg_quote($app, '~') . '"~', $html, $tag, PREG_OFFSET_CAPTURE);
            $first = $tag[0][1] ?? 0;
            // (`sail dev` links each of an app's CSS modules: one stylesheet or more, each once)
            preg_match_all(
                '~<link [^>]*data-mariner-css="' . preg_quote($app, '~') . '"[^>]*>~',
                $html,
                $links,
                PREG_OFFSET_CAPTURE,
            );
            $this->assertNotSame([], $links[0], "{$app}'s stylesheet");
            $this->assertSame(array_unique(array_column($links[0], 0)), array_column($links[0], 0));
            $this->assertLessThan($first, max(array_column($links[0], 1)), "{$app}'s stylesheets before its island");
            $this->assertMatchesRegularExpression(
                '~<link rel="modulepreload" href="[^"]*/' . preg_quote($app, '~') . '/[^"]+\.js[^"]*"~',
                substr($html, 0, $first),
                "{$app}'s module before its island",
            );
        }
        $parsed = Page::parse($html);
        $this->assertCount(count($apps), $parsed->islands);
        foreach ($parsed->islands as $i => $island) {
            $app = $apps[$i];
            $this->assertSame($app, $island->app());
            $this->assertSame('mariner-' . ($i + 1), $island->id());
            if ($order === 'in-order') {
                $this->assertTrue($island->tag->has('ssr'), "{$app} rendered in place");
                $content = substr($html, $island->tag->end, $island->contentEnd - $island->tag->end);
                $this->assertNotSame('', trim($content), "{$app}'s server HTML");
                continue;
            }
            $this->assertTrue($island->tag->has('stream'), "{$app} waits for its result");
            $result = strpos($html, "<template data-mariner-result=\"{$app}\">");
            $this->assertNotFalse($result, "{$app}'s result");
            $this->assertLessThan(strrpos($html, '</body>'), $result);
        }
    }

    /** @return array<string, array{string}> */
    public static function orders(): array
    {
        return ['in any order' => ['stream'], 'in order' => ['in-order']];
    }

    /**
     * The start lines before `</head>`: each app's stylesheet and module, and no stylesheet of an app anywhere else
     *
     * @param list<string> $apps
     */
    private static function assertEarlyHead(string $html, array $apps): void
    {
        $head = substr($html, 0, (int) strpos($html, '</head>'));
        foreach ($apps as $app) {
            $css = "data-mariner-css=\"{$app}\"";
            self::assertStringContainsString($css, $head, "{$app}'s stylesheet in <head>");
            self::assertSame(substr_count($head, $css), substr_count($html, $css), "{$app}'s stylesheets: in <head>");
            self::assertMatchesRegularExpression(
                '~<link rel="modulepreload" href="[^"]*/' . preg_quote($app, '~') . '/[^"]+\.js[^"]*"~',
                $head,
                "{$app}'s module in <head>",
            );
        }
    }

    /** @return list<string> */
    private static function apps(): array
    {
        $names = (string) (getenv('MARINER_RENDER_APPS') ?: 'tides,logbook');

        return array_values(array_filter(array_map('trim', explode(',', $names))));
    }
}
