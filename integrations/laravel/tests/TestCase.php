<?php

declare(strict_types=1);

namespace Mariner\Laravel\Tests;

use Illuminate\Support\Facades\Http;
use Mariner\Laravel\MarinerServiceProvider;
use Orchestra\Testbench\Attributes\WithEnv;
use Orchestra\Testbench\TestCase as Testbench;

// Testbench's default URL, whatever .env its skeleton holds: `composer preview` (testbench serve) writes one, APP_URL
// with its port, for as long as it runs
#[WithEnv('APP_URL', 'http://localhost')]
abstract class TestCase extends Testbench
{
    protected const URL = 'https://mariner.test/mfe/_mariner/render';

    protected function getPackageProviders($app): array
    {
        return [MarinerServiceProvider::class];
    }

    protected function defineEnvironment($app): void
    {
        $app['config']->set('mariner.url', self::URL);
        // TCP, whatever MARINER_RENDER_SOCKET the run has (EndpointTest takes it)
        $app['config']->set('mariner.socket', null);
        $app['config']->set('mariner.secret', 'sekret');
        $app['config']->set('app.key', 'base64:' . base64_encode(str_repeat('k', 32)));
    }

    /**
     * The render service's answer
     *
     * @param list<array<string, mixed>> $islands
     * @param list<string> $cookies
     *
     * @return array<string, mixed>
     */
    protected static function answer(
        array $islands,
        string $head = '',
        string $context = 'ctx-1',
        string $cacheControl = 'no-cache',
        array $cookies = [],
    ): array {
        return compact('islands', 'head', 'context', 'cacheControl', 'cookies');
    }

    /**
     * One rendered island of an answer
     *
     * @return array<string, mixed>
     */
    protected static function rendered(string $app, string $html, string $release = 'v1', ?string $id = null): array
    {
        return array_filter([
            'app' => $app,
            'id' => $id,
            'html' => $html,
            'attributes' => ['src' => "/mfe/{$app}/navigator-{$release}.js", 'ssr' => ''],
            'release' => $release,
            'ms' => 3,
        ], fn ($value) => $value !== null);
    }

    /**
     * An island of an answer the service could not render: `src` pinned (when the app's release is known), no HTML
     *
     * @return array<string, mixed>
     */
    protected static function failed(string $app, ?string $src, string $error): array
    {
        return ['app' => $app, 'attributes' => $src === null ? [] : ['src' => $src], 'error' => $error, 'ms' => 1];
    }

    /**
     * An island of an answer whose app navigated while rendering (its router redirected): no HTML, the URL named
     *
     * @return array<string, mixed>
     */
    protected static function redirected(string $app, string $src, string $url): array
    {
        return self::failed($app, $src, "redirected to {$url}") + ['redirect' => $url];
    }

    /**
     * What a call sent, as the service reads it
     *
     * @return array<string, mixed>
     */
    protected static function body(\Illuminate\Http\Client\Request $request): array
    {
        return json_decode($request->body(), true, 512, JSON_THROW_ON_ERROR);
    }

    protected function fakeAnswer(array $answer): void
    {
        Http::preventStrayRequests();
        Http::fake([self::URL => Http::response($answer)]);
    }
}
