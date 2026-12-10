<?php

declare(strict_types=1);

namespace Mariner\Laravel\Tests;

use CurlSharePersistentHandle;
use Illuminate\Http\Client\Request as ClientRequest;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Http;
use Mariner\Laravel\RenderClient;
use Mariner\Laravel\RenderFailed;
use PHPUnit\Framework\Attributes\RunInSeparateProcess;

/**
 * The calls reuse the process's connections to the render service (`mariner.reuse_connections`, PHP 8.5's persistent
 * curl share): every path sets the share, a real endpoint sees one connection where it saw one per call, and without
 * the share (switched off, PHP before 8.5) each call opens its own
 */
final class ConnectionReuseTest extends TestCase
{
    private const PORT = 4959;

    /** @var list<array<string, mixed>> the options each faked call was made with */
    private array $options = [];

    public function testEveryPathSetsTheSharedConnections(): void
    {
        $this->skipWithoutPersistentShare();
        config(['mariner.reuse_connections' => true]);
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

        $this->assertCount(5, $this->options);
        foreach ($this->options as $options) {
            $curl = $options['curl'] ?? [];
            $this->assertInstanceOf(CurlSharePersistentHandle::class, $curl[CURLOPT_SHARE] ?? null);
            $this->assertSame(RenderClient::MAX_IDLE, $curl[CURLOPT_MAXAGE_CONN] ?? null);
            $this->assertSame(RenderClient::MAX_LIFETIME, $curl[CURLOPT_MAXLIFETIME_CONN] ?? null);
        }
    }

    public function testSwitchedOffNoCallSharesItsConnection(): void
    {
        config(['mariner.reuse_connections' => false]);
        $this->fakeService();
        $client = app(RenderClient::class);

        $client->render([['app' => 'catalog']], Request::create('/shop'));
        $client->renderEach([[['app' => 'catalog']], [['app' => 'cart']]], Request::create('/shop'));

        $this->assertFalse($client->reusesConnections());
        $this->assertCount(3, $this->options);
        foreach ($this->options as $options) {
            $this->assertArrayNotHasKey('curl', $options);
        }
    }

    /** PHP before 8.5 has no persistent share: the calls go out as before, each on a connection of its own */
    #[RunInSeparateProcess]
    public function testWithoutThePersistentShareTheCallsGoOutAsBefore(): void
    {
        require __DIR__ . '/fixtures/no-persistent-share.php';
        $this->fakeService();
        $client = app(RenderClient::class);

        $this->assertFalse($client->reusesConnections());
        $client->render([['app' => 'catalog']], Request::create('/shop'));

        $this->assertCount(1, $this->options);
        $this->assertArrayNotHasKey('curl', $this->options[0]);
    }

    /**
     * Against a real endpoint: calls one after another reuse one connection, calls in parallel take one each and keep
     * them, a streamed call reuses them, and another round opens none
     */
    public function testARealServiceSeesTheConnectionsReused(): void
    {
        $this->skipWithoutPersistentShare();
        config(['mariner.reuse_connections' => true]);
        $server = $this->startEndpoint();
        try {
            $client = app(RenderClient::class);
            $round = function () use ($client): void {
                for ($i = 0; $i < 5; $i++) {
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
            // 9 calls, at most 2 at once: 2 connections (the count's own request not counted)
            $first = $this->connections() - 1;
            $this->assertLessThanOrEqual(2, $first);
            $round();
            $this->assertSame($first, $this->connections() - 2, 'another round opens no connection');
        } finally {
            self::stop($server);
        }
    }

    /** A kept connection the service closed (here: it restarted) is no failure: curl opens another */
    public function testAClosedConnectionIsNoFailure(): void
    {
        $this->skipWithoutPersistentShare();
        config(['mariner.reuse_connections' => true]);
        $client = app(RenderClient::class);
        $server = $this->startEndpoint();
        try {
            $client->render([['app' => 'catalog']], Request::create('/'));
        } finally {
            self::stop($server);
        }
        $server = $this->startEndpoint();
        try {
            $this->assertSame('<p>catalog</p>', $client->render([['app' => 'catalog']], Request::create('/'))
                ->islands[0]->html);
            $this->assertSame(1, $this->connections() - 1);
        } finally {
            self::stop($server);
        }
    }

    public function testSwitchedOffEachCallOpensItsOwnConnection(): void
    {
        config(['mariner.reuse_connections' => false]);
        $server = $this->startEndpoint();
        try {
            $client = app(RenderClient::class);
            for ($i = 0; $i < 5; $i++) {
                $client->render([['app' => 'catalog']], Request::create('/'));
            }

            $this->assertSame(5, $this->connections() - 1);
        } finally {
            self::stop($server);
        }
    }

    private function skipWithoutPersistentShare(): void
    {
        if (!function_exists('curl_share_init_persistent')) {
            $this->markTestSkipped('PHP ' . PHP_VERSION . ' has no persistent curl share (8.5+)');
        }
    }

    /** Answers every call as the service would, noting the options it was made with */
    private function fakeService(): void
    {
        Http::preventStrayRequests();
        Http::fake(function (ClientRequest $request, array $options) {
            $this->options[] = $options;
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

    /** @return resource */
    private function startEndpoint()
    {
        $process = @proc_open(
            ['node', __DIR__ . '/fixtures/connections-endpoint.mjs', (string) self::PORT],
            [1 => ['file', '/dev/null', 'w'], 2 => ['file', '/dev/null', 'w']],
            $pipes,
        );
        if (!is_resource($process)) {
            $this->markTestSkipped('node cannot run');
        }
        for ($i = 0; $i < 100; $i++) {
            // A connection that is no call: counted by the endpoint, as the count's own request is
            $socket = @fsockopen('127.0.0.1', self::PORT, $code, $message, 0.1);
            if ($socket !== false) {
                fclose($socket);
                config(['mariner.url' => 'http://127.0.0.1:' . self::PORT . '/_mariner/render']);
                $this->baseline = 0;
                $this->baseline = $this->connections();

                return $process;
            }
            if (!proc_get_status($process)['running']) {
                $this->markTestSkipped('the connections endpoint did not start on ' . self::PORT);
            }
            usleep(50000);
        }
        proc_terminate($process);
        $this->markTestSkipped('nothing listens on ' . self::PORT);
    }

    /** @param resource $server */
    private static function stop($server): void
    {
        proc_terminate($server);
        for ($i = 0; $i < 100 && proc_get_status($server)['running']; $i++) {
            usleep(20000);
        }
    }

    /** The connections the endpoint accepted since it started, its readiness probe and this request's left out */
    private int $baseline = 0;

    private function connections(): int
    {
        $count = json_decode(
            (string) file_get_contents('http://127.0.0.1:' . self::PORT . '/connections'),
            true,
        )['connections'];

        return $count - $this->baseline;
    }
}
