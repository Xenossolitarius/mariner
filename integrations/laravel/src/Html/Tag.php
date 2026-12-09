<?php

declare(strict_types=1);

namespace Mariner\Laravel\Html;

/**
 * A start tag found in a document.
 *
 * `start` is the offset of its `<`, `end` the offset after its `>`, `close` where to write another attribute (its
 * `>`, or the `/` of `/>`). For a raw text element (`script`, `style`, …) `contentEnd` is where its text ends and
 * `elementEnd` the offset after its end tag; the scanner has read past both.
 */
final class Tag
{
    /**
     * @param array<string, Attribute> $attributes by name, the first of each name (as a browser keeps it)
     */
    public function __construct(
        public readonly string $name,
        public readonly int $start,
        public readonly int $end,
        public readonly int $close,
        public readonly array $attributes,
        public readonly bool $selfClosing,
        public readonly ?int $contentEnd = null,
        public readonly ?int $elementEnd = null,
    ) {
    }

    public function has(string $name): bool
    {
        return isset($this->attributes[$name]);
    }

    /** The decoded value: '' for an attribute without one, null when the tag has none of that name */
    public function value(string $name): ?string
    {
        $attribute = $this->attributes[$name] ?? null;

        return $attribute === null ? null : ($attribute->value ?? '');
    }

    /** A raw text element's text (a script's), as written */
    public function text(string $html): string
    {
        return $this->contentEnd === null ? '' : substr($html, $this->end, $this->contentEnd - $this->end);
    }

    /** Whether the element ends where its start tag does (void, raw text read to its end tag, or `/>`) */
    public function selfContained(): bool
    {
        return $this->selfClosing || $this->elementEnd !== null || in_array($this->name, Scanner::VOID, true);
    }
}
