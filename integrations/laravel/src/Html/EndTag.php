<?php

declare(strict_types=1);

namespace Mariner\Laravel\Html;

/** An end tag found in a document: `start` is the offset of its `<`, `end` the offset after its `>` */
final class EndTag
{
    public function __construct(
        public readonly string $name,
        public readonly int $start,
        public readonly int $end,
    ) {
    }
}
