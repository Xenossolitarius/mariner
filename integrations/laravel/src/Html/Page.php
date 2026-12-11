<?php

declare(strict_types=1);

namespace Mariner\Laravel\Html;

use JsonException;
use stdClass;
use UnexpectedValueException;

/**
 * What the middleware needs of an HTML page: its islands, the elements by id (for `props-from`), and where its head
 * ends and its body starts.
 */
final class Page
{
    /**
     * @param list<Island> $islands
     * @param array<string, Tag> $ids the first element of each id, as `getElementById` finds it
     * @param int|null $bodyEnd the offset of the last `</body>` outside the islands
     */
    private function __construct(
        public readonly string $html,
        public readonly array $islands,
        public readonly array $ids,
        public readonly ?int $headEnd,
        public readonly ?int $bodyStart,
        public readonly ?int $bodyEnd = null,
    ) {
    }

    /**
     * @param bool $toHeadEnd stop at the first `</head>` outside the islands (what comes after it unread: the islands,
     *     ids and body's ends past it missing); a page without one is read whole
     */
    public static function parse(string $html, bool $toHeadEnd = false): self
    {
        $islands = [];
        $ids = [];
        $headEnd = null;
        $bodyStart = null;
        $bodyEnd = null;
        $open = null;
        $stack = [];
        $script = null;

        foreach (Scanner::tokens($html) as $token) {
            if ($token instanceof EndTag) {
                if ($open === null) {
                    if ($token->name === 'head') {
                        $headEnd ??= $token->start;
                        if ($toHeadEnd) {
                            break;
                        }
                    } elseif ($token->name === 'body') {
                        $bodyEnd = $token->start;
                    }
                    continue;
                }
                if (self::pop($stack, $token->name)) {
                    continue;
                }
                if ($token->name === 'mariner-island') {
                    $islands[] = new Island($open, $token->start, $token->end, $script);
                    $open = null;
                }
                continue;
            }

            $id = $token->value('id');
            if ($id !== null && $id !== '' && !isset($ids[$id])) {
                $ids[$id] = $token;
            }
            if ($open === null) {
                if ($token->name === 'mariner-island') {
                    $open = $token;
                    $stack = [];
                    $script = null;
                } elseif ($token->name === 'body') {
                    $bodyStart ??= $token->end;
                }
                continue;
            }
            // Inside an island: its direct children are the tags met while no element of its content is open
            if ($stack === [] && $script === null && self::isPropsScript($token)) {
                $script = $token;
            }
            if (!$token->selfContained()) {
                $stack[] = $token->name;
            }
        }

        return new self($html, $islands, $ids, $headEnd, $bodyStart, $bodyEnd);
    }

    /** A `<script type="application/json">` whose `data-mariner`, if any, is `props` (as the island runtime reads) */
    public static function isPropsScript(Tag $tag): bool
    {
        return $tag->name === 'script'
            && strtolower($tag->value('type') ?? '') === 'application/json'
            && ($tag->value('data-mariner') ?? 'props') === 'props';
    }

    /**
     * An island's props as the browser reads them: the `props` attribute, else the script `props-from` names, else
     * its JSON script child; null when it has none
     *
     * @throws UnexpectedValueException when they are not a JSON object
     */
    public function props(Island $island): ?stdClass
    {
        $tag = $island->tag;
        if ($tag->has('props')) {
            return self::object($tag->value('props') ?? '', 'the props attribute');
        }
        $from = $tag->value('props-from');
        if ($from !== null) {
            $script = $this->ids[$from] ?? null;
            if ($script === null || !self::isPropsScript($script)) {
                throw new UnexpectedValueException(
                    "props-from: no <script type=\"application/json\"> with id \"{$from}\"",
                );
            }

            return self::object($script->text($this->html), "the script #{$from}");
        }
        if ($island->script !== null) {
            return self::object($island->script->text($this->html), 'its JSON script');
        }

        return null;
    }

    /** The markup of an island's props script, as written */
    public function scriptMarkup(Island $island): string
    {
        $script = $island->script;
        if ($script === null) {
            return '';
        }

        return substr($this->html, $script->start, ($script->elementEnd ?? $script->end) - $script->start);
    }

    private static function object(string $json, string $where): stdClass
    {
        try {
            $value = json_decode(trim($json), false, 512, JSON_THROW_ON_ERROR);
        } catch (JsonException $error) {
            throw new UnexpectedValueException("{$where} is not JSON ({$error->getMessage()})");
        }
        if (!$value instanceof stdClass) {
            throw new UnexpectedValueException("{$where} is not a JSON object");
        }

        return $value;
    }

    /**
     * Closes the innermost open element of that name and those inside it; false when none is open
     *
     * @param list<string> $stack
     */
    private static function pop(array &$stack, string $name): bool
    {
        for ($i = count($stack) - 1; $i >= 0; $i--) {
            if ($stack[$i] === $name) {
                array_splice($stack, $i);

                return true;
            }
        }

        return false;
    }
}
