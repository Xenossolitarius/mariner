<?php

declare(strict_types=1);

namespace Mariner\Laravel;

use Illuminate\Contracts\Container\Container;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\HtmlString;
use InvalidArgumentException;

/**
 * Mariner's islands in Laravel: `tag()` writes an island for the middleware to render (what `@mariner` writes),
 * `island()` renders one now, for a streamed response the middleware cannot change; `cargo()` gives an app its cargo
 * for the page view.
 */
final class Mariner
{
    public function __construct(private readonly Container $container)
    {
    }

    /** The island renders only in the browser: `@mariner('promo', $props, 'client')`, as `['ssr' => false]` */
    public const CLIENT = 'client';

    /** The island renders on the server when it can (the default): `'ssr'`, as `['ssr' => true]` */
    public const SSR = 'ssr';

    /**
     * `<mariner-island name="{app}" ssr …></mariner-island>`: options are the tag's attributes (`id`, `loading`,
     * `timeout`, …; true writes the name alone, false and null nothing), `ssr` false leaves `ssr` out. A mode
     * (`'client'` or `'ssr'`) may stand for the options, or be in them without a key: `['client', 'id' => 'promo']`
     *
     * @param array<string|int, mixed>|string $options
     *
     * @throws InvalidArgumentException for props that are no JSON object, an attribute that is no name, or an unknown
     *     mode
     */
    public function tag(string $app, mixed $props = null, array|string $options = []): HtmlString
    {
        $options = self::options($options);
        $options = ['ssr' => $options['ssr'] ?? true] + $options;

        return new HtmlString(IslandTag::write($app, IslandTag::props($props), $options));
    }

    /**
     * The options with their mode, `'client'` or `'ssr'` (the options themselves, or a value without a key), as `ssr`
     *
     * @param array<string|int, mixed>|string $options
     *
     * @return array<string, mixed>
     */
    private static function options(array|string $options): array
    {
        $attributes = [];
        foreach (is_string($options) ? [$options] : $options as $name => $value) {
            if (is_string($name)) {
                $attributes[$name] = $value;
                continue;
            }
            $attributes['ssr'] = match ($value) {
                self::CLIENT => false,
                self::SSR => true,
                default => throw new InvalidArgumentException(
                    "Mariner: an island's mode is 'client' or 'ssr', got " . json_encode($value),
                ),
            };
        }

        return $attributes;
    }

    /**
     * Gives an app its cargo for this page view, in place of a run of its cargo (`cargo('shop', $data)`, or several:
     * `cargo(['shop' => $data, 'cart' => $other])`): sent with every render call that has the app's islands (cargo mode
     * `page`, `runtime` or `inline`; an app with `build` cargo or none refuses it, its islands then mount in the
     * browser), and embedded in the page once for its browser code: by the answer's head part, else by the middleware
     * (before `</head>`; streamed, by the end of the body for an app with `ssr` islands) or `island()`. A later call
     * replaces an app's value for the calls not made yet. The data is in the page, readable by anyone who loads it.
     *
     * @param string|array<string, mixed> $app an app's name, or each app's cargo by name
     *
     * @throws InvalidArgumentException for no app's name, or data JSON cannot write
     */
    public function cargo(string|array $app, mixed $data = null): void
    {
        if (is_array($app) && $app !== [] && array_is_list($app)) {
            throw new InvalidArgumentException(
                'Mariner: cargo() takes an app\'s name and its data, or data by app name',
            );
        }
        $view = $this->container->make(PageView::class);
        foreach (is_array($app) ? $app : [$app => $data] as $name => $value) {
            $view->giveCargo((string) $name, $value);
        }
    }

    /**
     * The island rendered now, with one call to the render service, preceded by the head part this call gave (the
     * app's CSS link and cargo, the first time the page view has the app): for a streamed response. Each call of a
     * page view carries the context the previous one returned, so all render the same releases with the same cargo,
     * and the canary seed the page view drew for a visitor without one (its cookie set by the middleware on a streamed
     * response, whose headers are gone by the time the island renders).
     * Without a render service, or when the call fails, the island without `ssr`, rendered in the browser. An app given
     * cargo (`cargo()`) whose script the page lacks gets it before the island.
     *
     * @param array<string|int, mixed>|string $options the tag's attributes and mode, as for tag(); `'client'` (`ssr`
     *     false) renders nothing now; `base` the page base for this call in place of `mariner.base` (`''`: none), not
     *     an attribute. In proxy mode (`RenderClient::proxied()`) no call: the tag with `ssr`, which Mariner in front
     *     renders
     */
    public function island(string $app, mixed $props = null, array|string $options = []): HtmlString
    {
        $options = self::options($options);
        $props = IslandTag::props($props);
        $render = ($options['ssr'] ?? true) !== false;
        $base = isset($options['base']) && is_scalar($options['base']) ? (string) $options['base'] : null;
        unset($options['ssr'], $options['base']);
        $client = $this->container->make(RenderClient::class);
        $view = $this->container->make(PageView::class);
        $request = $this->container->make('request');
        // Proxy mode: Mariner in front renders it from the bare tag (and reads the cargo script before it)
        if ($render && $client->proxied($request)) {
            $tag = IslandTag::write($app, $props, ['ssr' => true] + $options);

            return new HtmlString($view->cargoScripts([$app], $client->nonce()) . $tag);
        }
        if (!$render || !$client->enabled()) {
            return new HtmlString(
                $view->cargoScripts([$app], $client->nonce()) . IslandTag::write($app, $props, $options),
            );
        }

        $one = ['app' => $app];
        if ($props !== null) {
            $one['props'] = $props;
        }
        if (isset($options['id']) && is_scalar($options['id']) && (string) $options['id'] !== '') {
            $one['id'] = (string) $options['id'];
        }
        try {
            $result = $client->render([$one], $request, $view->context(), $base, $view->seed($request), $view->cargo());
        } catch (RenderFailed $failure) {
            Log::warning("Mariner: the render service failed, the island {$app} renders in the browser: "
                . $failure->getMessage(), ['url' => $client->url(), 'apps' => [$app]]);

            return new HtmlString(
                $view->cargoScripts([$app], $client->nonce()) . IslandTag::write($app, $props, $options),
            );
        }
        $view->record($result);
        $view->noteEmbedded($result->head);

        $answer = $result->islands[0];
        if ($answer->redirect !== null) {
            Log::info("Mariner: {$app} redirected to {$answer->redirect} while rendering, left to the browser");
        } elseif ($answer->error !== null) {
            Log::warning("Mariner: the render service could not render {$app}, left to the browser: {$answer->error}");
        }
        $attributes = $answer->attributes + $options;
        if ($answer->html !== null) {
            $attributes[IslandTag::RENDERED] = true;
        } else {
            unset($attributes['ssr']);
        }

        return new HtmlString($result->head . $view->cargoScripts([$app], $client->nonce())
            . IslandTag::write($app, $props, $attributes, $answer->html ?? ''));
    }
}
