<?php

declare(strict_types=1);

namespace Mariner\Laravel\Html;

/**
 * An attribute of a start tag: its lower-case name, its value with character references decoded (null when written
 * without one) and where its text is in the document.
 */
final class Attribute
{
    public function __construct(
        public readonly string $name,
        public readonly ?string $value,
        public readonly int $start,
        public readonly int $end,
    ) {
    }
}
