<?php

declare(strict_types=1);

namespace Mariner\Laravel;

/**
 * One island of the render service's answer: the app's server HTML (null: keep the fallback; `error` says why) and
 * the attributes for its tag (`src`, the release's module, and `ssr` with HTML). `redirect`: the URL the app navigated
 * to while rendering (its router's redirect); the island has no HTML and the browser renders it.
 */
final class RenderedIsland
{
    /**
     * @param array<string, string> $attributes
     */
    public function __construct(
        public readonly string $app,
        public readonly ?string $html,
        public readonly array $attributes,
        public readonly ?string $release,
        public readonly ?string $error,
        public readonly ?string $redirect = null,
    ) {
    }
}
