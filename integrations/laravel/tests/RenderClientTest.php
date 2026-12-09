<?php

declare(strict_types=1);

namespace Mariner\Laravel\Tests;

use Illuminate\Http\Request;
use Mariner\Laravel\RenderClient;
use Mariner\Laravel\RenderFailed;

/** The client against real sockets: the configured timeout ends a call that gets no answer */
final class RenderClientTest extends TestCase
{
    public function testAServiceThatDoesNotAnswerTimesOut(): void
    {
        // A socket that accepts connections and never answers (an ephemeral port, nothing else listens on it)
        $server = stream_socket_server('tcp://127.0.0.1:0', $code, $message);
        $this->assertNotFalse($server, $message);
        $port = (int) substr(strrchr(stream_socket_get_name($server, false), ':'), 1);
        config(['mariner.url' => "http://127.0.0.1:{$port}/mfe/_mariner/render", 'mariner.timeout' => 0.3]);

        $started = microtime(true);
        try {
            app(RenderClient::class)->render([['app' => 'catalog']], Request::create('/shop'));
            $this->fail('the call did not time out');
        } catch (RenderFailed $failure) {
            $this->assertStringContainsString('no answer within 0.3 s', $failure->getMessage());
        } finally {
            fclose($server);
        }
        $this->assertLessThan(2.0, microtime(true) - $started);
    }

    public function testAClosedPortFailsAtOnce(): void
    {
        $server = stream_socket_server('tcp://127.0.0.1:0');
        $port = (int) substr(strrchr(stream_socket_get_name($server, false), ':'), 1);
        fclose($server);
        config(['mariner.url' => "http://127.0.0.1:{$port}/mfe/_mariner/render"]);

        $this->expectException(RenderFailed::class);

        app(RenderClient::class)->render([['app' => 'catalog']], Request::create('/shop'));
    }
}
