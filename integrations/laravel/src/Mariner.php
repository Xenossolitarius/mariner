<?php

declare(strict_types=1);

namespace Mariner\Laravel;

use Illuminate\Contracts\Container\Container;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\HtmlString;
use InvalidArgumentException;

/**
 * Mariner's islands in Laravel: `tag()` writes an island for the middleware to render (what `@mariner` writes),
 * `island()` renders one now, for a streamed response the middleware cannot change.
 */
final class Mariner
{
    public function __construct(private readonly Container $container)
    {
    }

    /**
     * `<mariner-island name="{app}" ssr …></mariner-island>`: options are the tag's attributes (`id`, `loading`,
     * `timeout`, …; true writes the name alone, false and null nothing), `ssr` false leaves `ssr` out
     *
     * @param array<string, mixed> $options
     *
     * @throws InvalidArgumentException for props that are no JSON object or an attribute that is no name
     */
    public function tag(string $app, mixed $props = null, array $options = []): HtmlString
    {
        $options = ['ssr' => $options['ssr'] ?? true] + $options;

        return new HtmlString(IslandTag::write($app, IslandTag::props($props), $options));
    }

    /**
     * The island rendered now, with one call to the render service, preceded by the head part this call gave (the
     * app's CSS link and cargo, the first time the page view has the app): for a streamed response. Each call of a
     * page view carries the context the previous one returned, so all render the same releases with the same cargo,
     * and the canary seed the page view drew for a visitor without one (its cookie set by the middleware on a streamed
     * response, whose headers are gone by the time the island renders).
     * Without a render service, or when the call fails, the island without `ssr`, rendered in the browser.
     *
     * @param array<string, mixed> $options the tag's attributes, as for tag(); `ssr` false renders nothing now;
     *     `base` the page base for this call in place of `mariner.base` (`''`: none), not an attribute
     */
    public function island(string $app, mixed $props = null, array $options = []): HtmlString
    {
        $props = IslandTag::props($props);
        $render = ($options['ssr'] ?? true) !== false;
        $base = isset($options['base']) && is_scalar($options['base']) ? (string) $options['base'] : null;
        unset($options['ssr'], $options['base']);
        $client = $this->container->make(RenderClient::class);
        if (!$render || !$client->enabled()) {
            return new HtmlString(IslandTag::write($app, $props, $options));
        }

        $one = ['app' => $app];
        if ($props !== null) {
            $one['props'] = $props;
        }
        if (isset($options['id']) && is_scalar($options['id']) && (string) $options['id'] !== '') {
            $one['id'] = (string) $options['id'];
        }
        $view = $this->container->make(PageView::class);
        $request = $this->container->make('request');
        try {
            $result = $client->render([$one], $request, $view->context(), $base, $view->seed($request));
        } catch (RenderFailed $failure) {
            Log::warning("Mariner: the render service failed, the island {$app} renders in the browser: "
                . $failure->getMessage(), ['url' => $client->url(), 'apps' => [$app]]);

            return new HtmlString(IslandTag::write($app, $props, $options));
        }
        $view->record($result);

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

        return new HtmlString($result->head . IslandTag::write($app, $props, $attributes, $answer->html ?? ''));
    }
}
