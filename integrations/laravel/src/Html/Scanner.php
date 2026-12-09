<?php

declare(strict_types=1);

namespace Mariner\Laravel\Html;

use Generator;

/**
 * The tags of an HTML document, in order, as a browser's tokenizer finds them: comments, doctypes and the text of
 * raw text elements (a script's JSON, a style) are skipped, attribute values may be quoted either way or not at all,
 * and character references in them are decoded. It builds no tree: what it gives is enough to find islands, their
 * direct children and a script by its id, and to edit the document in place.
 */
final class Scanner
{
    /** Elements that have no end tag */
    public const VOID = [
        'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr',
    ];

    /** Elements whose content is text up to their end tag: a tag written in it is no tag */
    public const RAW_TEXT = [
        'script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript',
    ];

    private const SPACE = " \t\n\f\r";

    /**
     * @return Generator<int, Tag|EndTag>
     */
    public static function tokens(string $html): Generator
    {
        $length = strlen($html);
        $at = 0;
        while (($at = strpos($html, '<', $at)) !== false) {
            $next = $html[$at + 1] ?? '';
            if ($next === '!') {
                $at = substr($html, $at, 4) === '<!--' ? self::commentEnd($html, $at + 4) : self::after($html, $at + 2);
                continue;
            }
            if ($next === '?') {
                $at = self::after($html, $at + 2);
                continue;
            }
            if ($next === '/') {
                $first = $html[$at + 2] ?? '';
                if (ctype_alpha($first)) {
                    [$name, $nameEnd] = self::name($html, $at + 2);
                    $tag = self::attributes($html, $nameEnd);
                    if ($tag === null) {
                        return;
                    }
                    yield new EndTag($name, $at, $tag['end']);
                    $at = $tag['end'];
                } else {
                    $at = $first === '>' ? $at + 3 : self::after($html, $at + 2);
                }
                continue;
            }
            if (!ctype_alpha($next)) {
                $at++;
                continue;
            }

            [$name, $nameEnd] = self::name($html, $at + 1);
            $tag = self::attributes($html, $nameEnd);
            if ($tag === null) {
                return;
            }
            if (in_array($name, self::RAW_TEXT, true)) {
                [$contentEnd, $elementEnd] = self::rawTextEnd($html, $name, $tag['end']);
                yield new Tag(
                    $name,
                    $at,
                    $tag['end'],
                    $tag['close'],
                    $tag['attributes'],
                    $tag['selfClosing'],
                    $contentEnd,
                    $elementEnd,
                );
                $at = $elementEnd;
                continue;
            }
            yield new Tag($name, $at, $tag['end'], $tag['close'], $tag['attributes'], $tag['selfClosing']);
            if ($name === 'plaintext') {
                return;
            }
            $at = $tag['end'];
        }
    }

    /** A value with its character references decoded, as a browser decodes an attribute's */
    public static function decode(string $value): string
    {
        return str_contains($value, '&')
            ? html_entity_decode($value, ENT_QUOTES | ENT_HTML5 | ENT_SUBSTITUTE, 'UTF-8')
            : $value;
    }

    /** The offset after the next `>` (the end of the document when there is none) */
    private static function after(string $html, int $from): int
    {
        $end = strpos($html, '>', $from);

        return $end === false ? strlen($html) : $end + 1;
    }

    /** The offset after a comment whose text starts at $from (`<!-->` and `<!--->` end at once) */
    private static function commentEnd(string $html, int $from): int
    {
        if (($html[$from] ?? '') === '>') {
            return $from + 1;
        }
        if (substr($html, $from, 2) === '->') {
            return $from + 2;
        }
        $end = strpos($html, '-->', $from);

        return $end === false ? strlen($html) : $end + 3;
    }

    /**
     * A tag's name, lower case, and the offset after it
     *
     * @return array{string, int}
     */
    private static function name(string $html, int $from): array
    {
        $length = strcspn($html, self::SPACE . '/>', $from);

        return [strtolower(substr($html, $from, $length)), $from + $length];
    }

    /**
     * The attributes of a tag up to its `>`, null when the document ends first
     *
     * @return array{attributes: array<string, Attribute>, end: int, close: int, selfClosing: bool}|null
     */
    private static function attributes(string $html, int $at): ?array
    {
        $length = strlen($html);
        $attributes = [];
        while (true) {
            $at += strspn($html, self::SPACE, $at);
            if ($at >= $length) {
                return null;
            }
            $char = $html[$at];
            if ($char === '>') {
                return ['attributes' => $attributes, 'end' => $at + 1, 'close' => $at, 'selfClosing' => false];
            }
            if ($char === '/') {
                if (($html[$at + 1] ?? '') === '>') {
                    return ['attributes' => $attributes, 'end' => $at + 2, 'close' => $at, 'selfClosing' => true];
                }
                $at++;
                continue;
            }

            // A name runs to a space, `/`, `>` or `=` (its first character may be `=`)
            $start = $at;
            $nameLength = 1 + strcspn($html, self::SPACE . '/>=', $at + 1);
            $name = strtolower(substr($html, $at, $nameLength));
            $at += $nameLength;
            $value = null;
            $spaces = strspn($html, self::SPACE, $at);
            if (($html[$at + $spaces] ?? '') === '=') {
                $at += $spaces + 1;
                $at += strspn($html, self::SPACE, $at);
                $quote = $html[$at] ?? '';
                if ($quote === '"' || $quote === "'") {
                    $end = strpos($html, $quote, $at + 1);
                    if ($end === false) {
                        return null;
                    }
                    $value = self::decode(substr($html, $at + 1, $end - $at - 1));
                    $at = $end + 1;
                } else {
                    $valueLength = strcspn($html, self::SPACE . '>', $at);
                    $value = self::decode(substr($html, $at, $valueLength));
                    $at += $valueLength;
                }
            }
            $attributes[$name] ??= new Attribute($name, $value, $start, $at);
        }
    }

    /**
     * Where a raw text element's text ends (its end tag's `<`) and the offset after its end tag
     *
     * @return array{int, int}
     */
    private static function rawTextEnd(string $html, string $name, int $from): array
    {
        $length = strlen($html);
        $at = $from;
        while (($at = stripos($html, '</' . $name, $at)) !== false) {
            $after = $html[$at + 2 + strlen($name)] ?? '';
            if ($after === '' || $after === '/' || $after === '>' || str_contains(self::SPACE, $after)) {
                $tag = self::attributes($html, $at + 2 + strlen($name));

                return [$at, $tag === null ? $length : $tag['end']];
            }
            $at += 2;
        }

        return [$length, $length];
    }
}
