<?php

declare(strict_types=1);

namespace Mariner\Laravel;

/**
 * The render service's answer (`RenderIslandsResult`): the islands in the order they were asked, the head part (the
 * apps' CSS links and cargo, given once per app per page view), the page view's context token for the next call,
 * the cache control the page needs and the cookies to set on it.
 */
final class RenderResult
{
    private const ATTRIBUTE = '/^[a-z][a-z0-9-]*$/';

    /**
     * @param list<RenderedIsland> $islands
     * @param list<string> $cookies Set-Cookie values
     */
    public function __construct(
        public readonly array $islands,
        public readonly string $head,
        public readonly ?string $context,
        public readonly string $cacheControl,
        public readonly array $cookies,
    ) {
    }

    /**
     * @param array<mixed> $data the decoded JSON
     * @param list<array{app: string}> $asked the islands sent, to match the answer's
     *
     * @throws RenderFailed when it is not the service's answer to them
     */
    public static function from(array $data, array $asked): self
    {
        $answers = $data['islands'] ?? null;
        if (!is_array($answers) || !array_is_list($answers) || count($answers) !== count($asked)) {
            throw new RenderFailed('the answer has no islands, or not as many as asked');
        }
        $islands = [];
        foreach ($answers as $i => $answer) {
            if (!is_array($answer) || ($answer['app'] ?? null) !== $asked[$i]['app']) {
                throw new RenderFailed("the answer's island {$i} is not {$asked[$i]['app']}");
            }
            $attributes = $answer['attributes'] ?? [];
            if (!is_array($attributes)) {
                throw new RenderFailed("the answer's island {$i} has no attributes object");
            }
            foreach ($attributes as $name => $value) {
                if (!is_string($name) || preg_match(self::ATTRIBUTE, $name) !== 1 || !is_string($value)) {
                    throw new RenderFailed("the answer's island {$i} has an attribute that is not a name and a string");
                }
            }
            $islands[] = new RenderedIsland(
                $asked[$i]['app'],
                self::optionalString($answer, 'html', "island {$i}"),
                $attributes,
                self::optionalString($answer, 'release', "island {$i}"),
                self::optionalString($answer, 'error', "island {$i}"),
                self::optionalString($answer, 'redirect', "island {$i}"),
            );
        }
        $cookies = $data['cookies'] ?? [];
        if (!is_array($cookies) || !array_is_list($cookies) || array_filter($cookies, 'is_string') !== $cookies) {
            throw new RenderFailed('the answer\'s cookies are not a list of strings');
        }

        return new self(
            $islands,
            self::optionalString($data, 'head', 'the answer') ?? '',
            self::optionalString($data, 'context', 'the answer'),
            self::optionalString($data, 'cacheControl', 'the answer') ?? '',
            $cookies,
        );
    }

    /**
     * @param array<mixed> $data
     */
    private static function optionalString(array $data, string $key, string $where): ?string
    {
        $value = $data[$key] ?? null;
        if ($value !== null && !is_string($value)) {
            throw new RenderFailed("{$where}: {$key} is not a string");
        }

        return $value;
    }
}
