<?php

declare(strict_types=1);

namespace Mariner\Laravel;

use InvalidArgumentException;
use JsonException;
use stdClass;
use Stringable;

/**
 * Writes `<mariner-island>` tags, escaped as the Islands guide says for server templates: attribute values
 * HTML-escaped, the props' JSON in single quotes with `&`, `<`, `>` and `'` as character references.
 */
final class IslandTag
{
    /** Marks an island the inline helper rendered, so the middleware leaves it alone */
    public const RENDERED = 'data-mariner-rendered';

    private const JSON = JSON_UNESCAPED_UNICODE
        | JSON_UNESCAPED_SLASHES
        | JSON_PRESERVE_ZERO_FRACTION
        | JSON_INVALID_UTF8_SUBSTITUTE
        | JSON_THROW_ON_ERROR;

    private const NAME = '/^[A-Za-z_:][A-Za-z0-9_:.-]*$/';

    /** Attributes the tag writes from its own arguments */
    private const OWN = ['name', 'props'];

    /**
     * @param array<string, scalar|Stringable|null> $attributes true or '' writes the name alone, false and null
     *        nothing; `ssr` comes first
     */
    public static function write(string $app, ?stdClass $props, array $attributes, string $content = ''): string
    {
        $out = '<mariner-island name="' . self::escape($app) . '"';
        if (array_key_exists('ssr', $attributes)) {
            $attributes = ['ssr' => $attributes['ssr']] + $attributes;
        }
        foreach ($attributes as $name => $value) {
            $name = (string) $name;
            if (in_array(strtolower($name), self::OWN, true) || $value === null || $value === false) {
                continue;
            }
            if (!is_scalar($value) && !$value instanceof Stringable) {
                throw new InvalidArgumentException("Mariner: the island attribute {$name} is a string, number or bool");
            }
            $out .= ' ' . self::attribute($name, $value === true ? '' : (string) $value);
        }
        if ($props !== null) {
            $out .= " props='" . self::propsText($props) . "'";
        }

        return $out . '>' . $content . '</mariner-island>';
    }

    /** `name="value"`, or the name alone for an empty value */
    public static function attribute(string $name, string $value): string
    {
        if (preg_match(self::NAME, $name) !== 1) {
            throw new InvalidArgumentException("Mariner: \"{$name}\" is no attribute name");
        }

        return $value === '' ? $name : $name . '="' . self::escape($value) . '"';
    }

    /** The props' JSON as a single-quoted attribute value holds it */
    public static function propsText(stdClass $props): string
    {
        $json = json_encode($props, self::JSON);

        return str_replace("'", '&#39;', htmlspecialchars($json, ENT_NOQUOTES | ENT_SUBSTITUTE | ENT_HTML5, 'UTF-8'));
    }

    /**
     * Props as the render service and the island take them: a JSON object. An array with keys, an empty array, an
     * object, anything `JsonSerializable` that encodes as an object (a model, a collection with keys); null is none.
     *
     * @throws InvalidArgumentException for a list or a value that is no object in JSON
     */
    public static function props(mixed $props): ?stdClass
    {
        if ($props === null) {
            return null;
        }
        if ($props === []) {
            return new stdClass();
        }
        if (is_array($props) && array_is_list($props)) {
            throw new InvalidArgumentException('Mariner: an island\'s props are names and values, not a list');
        }
        try {
            $value = json_decode(json_encode($props, self::JSON), false, 512, JSON_THROW_ON_ERROR);
        } catch (JsonException $error) {
            throw new InvalidArgumentException(
                "Mariner: an island's props must encode as JSON ({$error->getMessage()})",
            );
        }
        if ($value === []) {
            return new stdClass();
        }
        if (!$value instanceof stdClass) {
            throw new InvalidArgumentException('Mariner: an island\'s props encode as a JSON object');
        }

        return $value;
    }

    private static function escape(string $value): string
    {
        return htmlspecialchars($value, ENT_QUOTES | ENT_SUBSTITUTE | ENT_HTML5, 'UTF-8');
    }
}
