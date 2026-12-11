<?php

declare(strict_types=1);

namespace Mariner\Laravel\Tests;

use Illuminate\Http\Client\Request as ClientRequest;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Route;
use Mariner\Laravel\RenderClient;
use Mariner\Laravel\RenderFailed;
use Symfony\Component\HttpFoundation\StreamedResponse;

/**
 * The calls over a Unix domain socket (`mariner.socket`, `MARINER_RENDER_SOCKET`): every path, buffered, pooled,
 * streamed and piped, connects to the socket (`CURLOPT_UNIX_SOCKET_PATH`), the URL naming the path and `Host`; against
 * real endpoints on a socket (Node): the connections kept, apart from TCP's, no proxy, a missing socket a failed call
 */
final class SocketTest extends TestCase
{
    private const PORT = 4958;

    private const PAGE_FIXTURE = __DIR__ . '/../../fixtures/page-endpoint.mjs';

    private const PROXY_VARIABLES = [
        'HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy',
    ];

    /** @var list<array{url: string, options: array<string, mixed>}> */
    private array $calls = [];

    private ?string $dir = null;

    protected function tearDown(): void
    {
        if ($this->dir !== null) {
            foreach (glob($this->dir . '/*') ?: [] as $file) {
                @unlink($file);
            }
            @rmdir($this->dir);
            $this->dir = null;
        }
        parent::tearDown();
    }

    public function testTheSettingComesFromTheEnvironment(): void
    {
        $config = require __DIR__ . '/../config/mariner.php';
        $this->assertArrayHasKey('socket', $config);

        config(['mariner.socket' => '  /run/mariner/mariner.sock ']);
        $client = app(RenderClient::class);
        $this->assertSame('/run/mariner/mariner.sock', $client->socket());
        $this->assertSame(['url' => self::URL, 'socket' => '/run/mariner/mariner.sock'], $client->target());

        config(['mariner.socket' => null]);
        $this->assertSame('', $client->socket());
        $this->assertSame(['url' => self::URL], $client->target());
    }

    public function testEveryPathConnectsToTheSocket(): void
    {
        config(['mariner.socket' => '/run/mariner/mariner.sock', 'mariner.form' => 'pipe']);
        $this->fakeService();
        $client = app(RenderClient::class);

        $client->render([['app' => 'catalog']], Request::create('/shop'));
        $client->renderEach([[['app' => 'catalog']], [['app' => 'cart']]], Request::create('/shop'));
        $client->streamCalls(
            [[['app' => 'catalog', 'id' => 'catalog-1']], [['app' => 'cart', 'id' => 'cart-1']]],
            Request::create('/shop'),
            null,
            null,
            null,
            fn () => null,
        );
        Route::get('/shop', fn () => self::page())->middleware('mariner');
        $this->get('/shop')->assertOk();

        $this->assertCount(6, $this->calls);
        foreach ($this->calls as $call) {
            $this->assertSame('/run/mariner/mariner.sock', $call['options']['curl'][CURLOPT_UNIX_SOCKET_PATH] ?? null);
            // The socket carries plain HTTP: the https URL keeps its host and path
            $this->assertStringStartsWith('http://mariner.test/mfe/_mariner/', $call['url']);
        }
        $this->assertStringEndsWith('/_mariner/page', $this->calls[5]['url']);
    }

    public function testWithoutASocketTheCallsAreAsBefore(): void
    {
        config(['mariner.reuse_connections' => false]);
        $this->fakeService();
        $client = app(RenderClient::class);

        $client->render([['app' => 'catalog']], Request::create('/shop'));

        $this->assertCount(1, $this->calls);
        $this->assertSame(self::URL, $this->calls[0]['url']);
        $this->assertArrayNotHasKey('curl', $this->calls[0]['options']);
    }

    /**
     * Against a real endpoint on a socket: every path renders over it, `Host` the URL's, no request line in a proxy's
     * form; with the persistent share (PHP 8.5+) one round opens at most two connections and the next none, and TCP
     * calls in between keep their own
     */
    public function testARealServiceOnASocket(): void
    {
        $socket = $this->socketPath('c.sock');
        $server = $this->startEndpoint($socket);
        try {
            config(['mariner.url' => 'http://localhost/_mariner/render', 'mariner.socket' => $socket]);
            $client = app(RenderClient::class);
            $round = function () use ($client): void {
                for ($i = 0; $i < 3; $i++) {
                    $this->assertSame('<p>catalog</p>', $client->render([['app' => 'catalog']], Request::create('/'))
                        ->islands[0]->html);
                }
                $each = $client->renderEach([[['app' => 'catalog']], [['app' => 'cart']]], Request::create('/'));
                foreach ($each as $one) {
                    $this->assertNotInstanceOf(RenderFailed::class, $one);
                }
                $ends = $client->streamCalls(
                    [[['app' => 'catalog', 'id' => 'catalog-1']], [['app' => 'cart', 'id' => 'cart-1']]],
                    Request::create('/'),
                    null,
                    null,
                    null,
                    fn () => null,
                );
                foreach ($ends as $end) {
                    $this->assertIsArray($end);
                }
            };

            $round();
            $first = self::counts();
            $this->assertSame(0, $first['connections'] - 1, 'no call went over TCP');
            $this->assertSame(array_fill(0, 7, 'localhost'), $first['hosts']);
            $this->assertSame(0, $first['absolute']);
            if (!$client->reusesConnections()) {
                $this->assertSame(7, $first['socket']);

                return;
            }
            $this->assertLessThanOrEqual(2, $first['socket']);

            // TCP calls between socket calls on the same share: each kind on its own connections
            config(['mariner.url' => 'http://127.0.0.1:' . self::PORT . '/_mariner/render', 'mariner.socket' => '']);
            $client->render([['app' => 'catalog']], Request::create('/'));
            config(['mariner.url' => 'http://localhost/_mariner/render', 'mariner.socket' => $socket]);
            $round();
            config(['mariner.url' => 'http://127.0.0.1:' . self::PORT . '/_mariner/render', 'mariner.socket' => '']);
            $client->render([['app' => 'catalog']], Request::create('/'));

            $then = self::counts();
            $this->assertSame($first['socket'], $then['socket'], 'another round opens no socket connection');
            // The TCP calls' one connection, and the counts' own two requests
            $this->assertSame(3, $then['connections']);
            $this->assertCount(14, $then['hosts']);
        } finally {
            self::stop($server);
        }
    }

    /** The environment's proxy never applies to a socket call (libcurl uses none for a socket); a TCP call takes it */
    public function testTheEnvironmentsProxyDoesNotApply(): void
    {
        $socket = $this->socketPath('p.sock');
        $server = $this->startEndpoint($socket);
        $saved = [];
        foreach (self::PROXY_VARIABLES as $name) {
            $saved[$name] = [getenv($name), $_SERVER[$name] ?? null];
            putenv("{$name}=http://127.0.0.1:9");
            $_SERVER[$name] = 'http://127.0.0.1:9';
        }
        try {
            config(['mariner.url' => 'http://mariner.test/_mariner/render', 'mariner.socket' => $socket]);
            $client = app(RenderClient::class);
            $this->assertSame('<p>catalog</p>', $client->render([['app' => 'catalog']], Request::create('/'))
                ->islands[0]->html);
            $ends = $client->streamCalls(
                [[['app' => 'cart', 'id' => 'cart-1']]],
                Request::create('/'),
                null,
                null,
                null,
                fn () => null,
            );
            $this->assertIsArray($ends[0]);
            $counts = self::counts();
            $this->assertSame(0, $counts['absolute']);
            $this->assertSame(['mariner.test', 'mariner.test'], $counts['hosts']);

            // The proxy is in force: a call over TCP to the same endpoint goes to it, and fails
            config(['mariner.url' => 'http://127.0.0.1:' . self::PORT . '/_mariner/render', 'mariner.socket' => '']);
            $this->expectException(RenderFailed::class);
            $client->render([['app' => 'catalog']], Request::create('/'));
        } finally {
            foreach ($saved as $name => [$value, $serverValue]) {
                putenv($value === false ? $name : "{$name}={$value}");
                if ($serverValue === null) {
                    unset($_SERVER[$name]);
                } else {
                    $_SERVER[$name] = $serverValue;
                }
            }
            self::stop($server);
        }
    }

    /** A socket nothing listens on is a failed call: the page as it came minus `ssr`, one warning naming the socket */
    public function testAMissingSocketIsAFailedCall(): void
    {
        Log::spy();
        $socket = $this->socketPath('none.sock');
        config(['mariner.url' => 'http://localhost/_mariner/render', 'mariner.socket' => $socket]);
        Route::get('/shop', fn () => self::page())->middleware('mariner');

        $html = (string) $this->get('/shop')->assertOk()->getContent();

        $this->assertSame(str_replace(' ssr', '', self::page()), $html);
        Log::shouldHaveReceived('warning')->once()->withArgs(fn (string $message, array $context): bool =>
            ($context['socket'] ?? null) === $socket);
    }

    /** The pipe over a socket: the shared fake page endpoint on one, a buffered page and a streamed one */
    public function testThePipeOverASocket(): void
    {
        $socket = $this->socketPath('p.sock');
        [$process, $pipes, $url] = $this->startPageEndpoint($socket);
        try {
            config(['mariner.url' => $url, 'mariner.socket' => $socket, 'mariner.form' => 'pipe']);
            Route::get('/shop', fn () => self::page())->middleware('mariner');
            Route::get('/stream', fn () => self::page())->middleware('mariner:in-order');

            $first = (string) $this->get('/shop')->assertOk()->getContent();
            $this->assertStringContainsString('<fixture-render app="catalog">', $first);
            $echo = self::echo($first);
            $this->assertSame('localhost', $echo['socket']['host']);
            $this->assertSame('Bearer sekret', $echo['authorization']);

            $response = $this->get('/stream')->assertOk();
            $this->assertInstanceOf(StreamedResponse::class, $response->baseResponse);
            $streamed = $response->streamedContent();
            $this->assertStringContainsString('<fixture-render app="cart">', $streamed);
            $this->assertSame('in-order', self::echo($streamed)['stream']);
            if (app(RenderClient::class)->reusesConnections()) {
                $this->assertSame($echo['socket']['connection'], self::echo($streamed)['socket']['connection']);
            }
        } finally {
            foreach ($pipes as $pipe) {
                if (is_resource($pipe)) {
                    fclose($pipe);
                }
            }
            proc_terminate($process);
            proc_close($process);
        }
    }

    private function fakeService(): void
    {
        Http::preventStrayRequests();
        Http::fake(function (ClientRequest $request, array $options) {
            $this->calls[] = ['url' => $request->url(), 'options' => $options];
            if (str_ends_with($request->url(), '/page')) {
                return Http::response($request->body(), 200, ['Content-Type' => 'text/html; charset=utf-8']);
            }
            $islands = array_map(fn (array $island): array => [
                'app' => $island['app'],
                'html' => "<p>{$island['app']}</p>",
                'attributes' => ['src' => "/mfe/{$island['app']}/navigator.js", 'ssr' => ''],
            ] + (isset($island['id']) ? ['id' => $island['id']] : []), $request->data()['islands']);
            if ($request->hasHeader('Accept', RenderClient::NDJSON)) {
                $lines = [['type' => 'start', 'head' => '']];
                foreach ($islands as $island) {
                    $lines[] = ['type' => 'app', 'app' => $island['app'], 'islands' => [$island], 'head' => '',
                        'markup' => ''];
                }
                $lines[] = ['type' => 'end', 'context' => 'ctx', 'cacheControl' => 'no-cache', 'cookies' => []];

                return Http::response(
                    implode('', array_map(fn (array $line): string => json_encode($line) . "\n", $lines)),
                    200,
                    ['Content-Type' => 'application/x-ndjson'],
                );
            }

            return Http::response(['islands' => $islands, 'head' => '', 'context' => 'ctx', 'cookies' => []]);
        });
    }

    /** A path for a socket in a temporary directory of the test's own, short enough for sun_path */
    private function socketPath(string $name): string
    {
        $this->dir ??= rtrim(sys_get_temp_dir(), '/') . '/mlv-' . getmypid();
        if (!is_dir($this->dir)) {
            mkdir($this->dir, 0700, true);
        }
        $path = "{$this->dir}/{$name}";
        if (strlen($path) > 100) {
            $this->markTestSkipped("the socket's path is too long for sun_path: {$path}");
        }

        return $path;
    }

    /** @return resource */
    private function startEndpoint(string $socket)
    {
        $process = @proc_open(
            ['node', __DIR__ . '/fixtures/connections-endpoint.mjs', (string) self::PORT, $socket],
            [1 => ['file', '/dev/null', 'w'], 2 => ['file', '/dev/null', 'w']],
            $pipes,
        );
        if (!is_resource($process)) {
            $this->markTestSkipped('node cannot run');
        }
        for ($i = 0; $i < 100; $i++) {
            if (file_exists($socket) && @fsockopen('127.0.0.1', self::PORT, $code, $message, 0.1) !== false) {
                return $process;
            }
            if (!proc_get_status($process)['running']) {
                $this->markTestSkipped('the connections endpoint did not start on ' . self::PORT);
            }
            usleep(50000);
        }
        proc_terminate($process);
        $this->markTestSkipped("nothing listens on {$socket}");
    }

    /** @return array{resource, array<int, resource>, string} */
    private function startPageEndpoint(string $socket): array
    {
        $process = @proc_open(
            ['node', self::PAGE_FIXTURE, '--socket', $socket, '--secret', 'sekret', '--root-base', 'mfe'],
            [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['file', '/dev/null', 'w']],
            $pipes,
        );
        if (!is_resource($process)) {
            $this->markTestSkipped('node cannot run');
        }
        $read = [$pipes[1]];
        $none = null;
        $ready = @stream_select($read, $none, $none, 10) === 1
            && preg_match('~^ready (\S+)~', (string) fgets($pipes[1]), $found) === 1;
        if ($ready) {
            return [$process, $pipes, $found[1]];
        }
        proc_terminate($process);
        $this->markTestSkipped('the fake page endpoint did not start');
    }

    /** @param resource $server */
    private static function stop($server): void
    {
        proc_terminate($server);
        for ($i = 0; $i < 100 && proc_get_status($server)['running']; $i++) {
            usleep(20000);
        }
    }

    /**
     * What the endpoint saw: TCP connections (the readiness probe and this request's own counted), socket connections,
     * the socket calls' `Host` headers, the calls in a proxy's form
     *
     * @return array{connections: int, socket: int, hosts: list<string|null>, absolute: int}
     */
    private static function counts(): array
    {
        $counts = json_decode(
            (string) file_get_contents('http://127.0.0.1:' . self::PORT . '/connections'),
            true,
        );
        // The readiness probe's connection
        $counts['connections']--;

        return $counts;
    }

    private static function page(): string
    {
        return "<!DOCTYPE html>\n<html>\n<head><title>Shop</title></head>\n<body><h1>Shop</h1>\n"
            . '<mariner-island name="catalog" ssr props=\'{"category":"boots"}\'><p>…</p></mariner-island>' . "\n"
            . '<mariner-island ssr name="cart"><p>Loading the cart…</p></mariner-island>' . "\n</body>\n</html>";
    }

    /** @return array<string, mixed> what the fixture read from the call */
    private static function echo(string $html): array
    {
        preg_match('~<script type="application/json" id="fixture-echo"[^>]*>(.*?)</script>~s', $html, $found);

        return json_decode($found[1] ?? 'null', true, 512, JSON_THROW_ON_ERROR) ?? [];
    }
}
