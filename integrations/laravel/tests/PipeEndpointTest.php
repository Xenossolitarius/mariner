<?php

declare(strict_types=1);

namespace Mariner\Laravel\Tests;

use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Route;
use Mariner\Laravel\Facades\Mariner;
use Mariner\Laravel\StreamOutput;
use Symfony\Component\HttpFoundation\StreamedResponse;

/**
 * The pipe form through a real connection: the shared fake page endpoint (`integrations/fixtures/page-endpoint.mjs`,
 * Node), which speaks the pipe as Mariner does: the page in two parts when streamed, `fixture:delay` (the first byte
 * late), `fixture:pause` (the rest late), `fixture:cut` (the connection gone after the first part), `fixture:status`.
 * Skipped without Node
 */
final class PipeEndpointTest extends TestCase
{
    private const FIXTURE = __DIR__ . '/../../fixtures/page-endpoint.mjs';

    /** @var resource|null */
    private static mixed $process = null;

    /** @var array<int, resource> */
    private static array $pipes = [];

    private static ?string $url = null;

    public static function setUpBeforeClass(): void
    {
        $process = @proc_open(
            ['node', self::FIXTURE, '--port', '0', '--secret', 'sekret', '--root-base', 'mfe'],
            [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['file', '/dev/null', 'w']],
            $pipes,
        );
        if (!is_resource($process)) {
            return;
        }
        self::$process = $process;
        self::$pipes = $pipes;
        $read = [$pipes[1]];
        $none = null;
        if (@stream_select($read, $none, $none, 10) === 1) {
            $line = (string) fgets($pipes[1]);
            if (preg_match('~^ready (\S+)~', $line, $found) === 1) {
                self::$url = $found[1];
            }
        }
    }

    public static function tearDownAfterClass(): void
    {
        foreach (self::$pipes as $pipe) {
            if (is_resource($pipe)) {
                fclose($pipe);
            }
        }
        if (is_resource(self::$process)) {
            proc_terminate(self::$process);
            proc_close(self::$process);
        }
        self::$process = null;
        self::$pipes = [];
        self::$url = null;
    }

    protected function setUp(): void
    {
        parent::setUp();
        if (self::$url === null) {
            $this->markTestSkipped('the fake page endpoint (Node) did not start');
        }
        config(['mariner.url' => self::$url, 'mariner.form' => 'pipe', 'mariner.timeout' => 2]);
    }

    public function testABufferedPageRendersWithTheVisitorsHeadersAndASeed(): void
    {
        Route::get('/shop/{item}', function () {
            Mariner::cargo('cart', ['items' => 3]);

            return self::page();
        })->middleware('mariner:/shop');

        $response = $this->withHeaders(['Accept-Language' => 'de', 'X-Other' => 'no'])
            ->get('/shop/boots?page=2')
            ->assertOk();

        $html = (string) $response->getContent();
        $this->assertStringContainsString(
            '<mariner-island name="catalog" ssr props="{&quot;category&quot;:&quot;boots&quot;}" '
                . 'src="/fixture/catalog/navigator.js"><fixture-render app="catalog">',
            $html,
        );
        $echo = self::echo($html);
        $this->assertSame('http://localhost/shop/boots?page=2', $echo['request']['url']);
        $this->assertSame(['accept-language' => 'de', 'user-agent' => 'Symfony'], $echo['request']['headers']);
        $this->assertSame('/shop', $echo['base']);
        $this->assertSame('buffered', $echo['stream']);
        $this->assertSame('Bearer sekret', $echo['authorization']);
        $this->assertSame(['cart' => ['items' => 3]], $echo['cargo']);
        $this->assertSame(['cache-control' => 'no-cache, private'], $echo['headers']);
        // The fixture drew a seed: its cookie, and no-store
        $this->assertSame('fixture-seed', $response->getCookie('mariner_seed', false)?->getValue());
        $this->assertTrue($response->headers->hasCacheControlDirective('no-store'));
        $this->assertSame(['Cookie'], $response->getVary());
    }

    public function testAnIslandsRedirectIsThePagesWhenAskedFor(): void
    {
        Log::spy();
        $page = str_replace('<body>', '<body><mariner-island name="redirect-login" ssr '
            . 'props="{&quot;to&quot;:&quot;/login?next=1&quot;}"></mariner-island>', self::page());
        Route::get('/shop', fn () => $page)->middleware('mariner');
        Route::get('/streamed', fn () => $page)->middleware('mariner:in-order');

        // Not asked for: the page, the island left to the browser
        $this->assertStringContainsString(
            '<mariner-island name="redirect-login" props=',
            (string) $this->get('/shop')->assertOk()->getContent(),
        );
        Log::shouldHaveReceived('warning')->once();

        config(['mariner.island_redirects' => true]);
        $response = $this->get('/shop')->assertStatus(302);
        $this->assertSame('/login?next=1', $response->headers->get('Location'));
        $this->assertSame('', $response->getContent());
        $this->assertTrue($response->headers->hasCacheControlDirective('no-store'));
        $this->assertSame('fixture-seed', $response->getCookie('mariner_seed', false)?->getValue());
        Log::shouldHaveReceived('warning')->once();

        // Streamed: the status has left
        $this->assertStringContainsString(
            '<mariner-island name="redirect-login" props=',
            $this->get('/streamed')->assertOk()->streamedContent(),
        );
    }

    public function testAStreamedPageGoesOutAsItArrives(): void
    {
        $parts = $this->recordParts();
        Route::get('/shop', fn () => self::page('<!-- fixture:pause=400 -->'))->middleware('mariner:stream');

        $response = $this->get('/shop')->assertOk();
        $this->assertInstanceOf(StreamedResponse::class, $response->baseResponse);
        $this->assertTrue($response->headers->hasCacheControlDirective('no-store'));
        $this->assertSame('no', $response->headers->get('X-Accel-Buffering'));
        $this->assertSame('fixture-seed', $response->getCookie('mariner_seed', false)?->getValue());

        $timed = $this->sendTimed($response->baseResponse, $parts);
        // The page up to its first island at once, the rest once the endpoint sent it
        $this->assertGreaterThanOrEqual(2, count($timed));
        $this->assertLessThan(150, $timed[0][0]);
        $this->assertStringNotContainsString('<mariner-island', $timed[0][1]);
        $this->assertGreaterThanOrEqual(300, $timed[count($timed) - 1][0]);
        $html = implode('', array_column($timed, 1));
        $this->assertSame('any-order', self::echo($html)['stream']);
        $this->assertStringEndsWith("</body>\n</html>", $html);
    }

    public function testNoFirstByteWithinTheTimeoutSendsThePageWithoutSsr(): void
    {
        Log::spy();
        config(['mariner.timeout' => 0.3]);
        Route::get('/shop', fn () => self::page('<!-- fixture:delay=1500 -->'))->middleware('mariner:stream');

        $started = microtime(true);
        $response = $this->get('/shop')->assertOk();

        $this->assertLessThan(1.0, microtime(true) - $started);
        $this->assertNotInstanceOf(StreamedResponse::class, $response->baseResponse);
        $this->assertStringNotContainsString(' ssr', (string) $response->getContent());
        Log::shouldHaveReceived('warning')->once()->withArgs(fn (string $message): bool =>
            str_ends_with($message, 'no answer within 0.3 s'));
    }

    public function testTheTimeoutEndsAtTheFirstByte(): void
    {
        config(['mariner.timeout' => 0.3]);
        Route::get('/shop', fn () => self::page('<!-- fixture:pause=600 -->'))->middleware('mariner');

        $html = (string) $this->get('/shop')->assertOk()->getContent();

        $this->assertStringContainsString('<fixture-render app="cart">', $html);
    }

    public function testAStreamedAnswerThatBreaksOffEndsThePageShort(): void
    {
        Log::spy();
        $parts = $this->recordParts();
        Route::get('/shop', fn () => self::page('<!-- fixture:cut -->'))->middleware('mariner:in-order');

        $response = $this->get('/shop')->assertOk();
        $html = implode('', array_column($this->sendTimed($response->baseResponse, $parts), 1));

        $this->assertStringContainsString('<h1>Shop</h1>', $html);
        $this->assertStringNotContainsString('<mariner-island', $html);
        Log::shouldHaveReceived('warning')->once()->withArgs(fn (string $message): bool =>
            str_starts_with($message, "Mariner: the page endpoint's answer broke off, the page ends short: "));
    }

    public function testABufferedAnswerThatBreaksOffSendsThePageWithoutSsr(): void
    {
        Log::spy();
        Route::get('/shop', fn () => self::page('<!-- fixture:cut -->'))->middleware('mariner');

        $html = (string) $this->get('/shop')->assertOk()->getContent();

        $this->assertSame(str_replace(' ssr', '', self::page('<!-- fixture:cut -->')), $html);
        Log::shouldHaveReceived('warning')->once()->withArgs(fn (string $message): bool =>
            str_contains($message, 'broke off'));
    }

    public function testAWrongSecretIsAFailedCall(): void
    {
        Log::spy();
        config(['mariner.secret' => 'wrong']);
        Route::get('/shop', fn () => self::page())->middleware('mariner:stream');

        $html = (string) $this->get('/shop')->assertOk()->getContent();

        $this->assertStringNotContainsString(' ssr', $html);
        Log::shouldHaveReceived('warning')->once()->withArgs(fn (string $message): bool => str_ends_with(
            $message,
            'the page endpoint answered 401: a valid Authorization: Bearer token is required',
        ));
    }

    public function testAVisitorWithASeedGetsNoCookie(): void
    {
        Route::get('/shop', fn () => self::page())->middleware('mariner:stream');

        $response = $this->withHeaders(['Cookie' => 'mariner_seed=mine'])->get('/shop')->assertOk();
        $response->streamedContent();

        $this->assertNull($response->getCookie('mariner_seed', false));
    }

    private static function page(string $marker = ''): string
    {
        return "<!DOCTYPE html>\n<html>\n<head><title>Shop</title></head>\n<body>{$marker}<h1>Shop</h1>\n"
            . '<mariner-island name="catalog" ssr props=\'{"category":"boots"}\'><p>…</p></mariner-island>' . "\n"
            . '<mariner-island ssr name="cart"><p>Loading the cart…</p></mariner-island>' . "\n</body>\n</html>";
    }

    /** @return array<string, mixed> what the fixture read from the call */
    private static function echo(string $html): array
    {
        preg_match('~<script type="application/json" id="fixture-echo"[^>]*>(.*?)</script>~s', $html, $found);

        return json_decode($found[1] ?? 'null', true, 512, JSON_THROW_ON_ERROR) ?? [];
    }

    /** @return \ArrayObject<int, array{int, string}> each part written, with its time */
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
     * Sends a streamed response's content, timing each part from the start of the sending
     *
     * @param \ArrayObject<int, array{int, string}> $parts
     *
     * @return list<array{int, string}>
     */
    private function sendTimed(mixed $response, \ArrayObject $parts): array
    {
        $this->app->make(StreamOutput::class)->start = microtime(true);
        ob_start();
        $response->sendContent();
        ob_end_clean();

        return array_values($parts->getArrayCopy());
    }
}
