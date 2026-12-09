<?php

declare(strict_types=1);

namespace Mariner\Laravel\Html;

/**
 * A `<mariner-island>` of a page: its start tag, where its content ends (its end tag's `<`), the offset after its end
 * tag, and its first direct child that holds props (`<script type="application/json">`, not `data-mariner="cargo"`).
 */
final class Island
{
    public function __construct(
        public readonly Tag $tag,
        public readonly int $contentEnd,
        public readonly int $end,
        public readonly ?Tag $script,
    ) {
    }

    /** The app's name, its `name` attribute */
    public function app(): string
    {
        return trim($this->tag->value('name') ?? '');
    }

    public function id(): ?string
    {
        return $this->tag->value('id');
    }
}
