<?php

declare(strict_types=1);

namespace Mariner\Laravel;

use Closure;
use InvalidArgumentException;
use Symfony\Component\HttpFoundation\Cookie;
use Symfony\Component\HttpFoundation\ResponseHeaderBag;

/**
 * What the pipe made of a page (`PagePipe::send()`): its new content (Mariner's answer read whole, or the page
 * without `ssr` when the call failed), or what sends Mariner's answer as it arrives, or where an island redirected the
 * page; and the answer's headers the response takes.
 *
 * @internal
 */
final class PipedPage
{
    /**
     * @param string|null $html the page's content now; null: as it was
     * @param (Closure(): void)|null $send streamed: what writes the answer as it arrives
     * @param array<string, string> $headers set as they are (`Cache-Control`, `X-Accel-Buffering`)
     * @param string $vary the answer's `Vary` names, added to the page's
     * @param list<string> $cookies the answer's `Set-Cookie` values
     * @param string|null $location the page is a redirect there (`mariner.island_redirects`)
     */
    public function __construct(
        public readonly ?string $html = null,
        public readonly ?Closure $send = null,
        public readonly array $headers = [],
        public readonly string $vary = '',
        public readonly array $cookies = [],
        public readonly ?string $location = null,
    ) {
    }

    /** The answer's headers on the response's: set, `Vary` merged, each cookie added */
    public function applyTo(ResponseHeaderBag $headers): void
    {
        foreach ($this->headers as $name => $value) {
            $headers->set($name, $value);
        }
        if ($this->vary !== '') {
            $headers->set('Vary', implode(', ', self::merged($headers->all('vary'), $this->vary)));
        }
        foreach ($this->cookies as $value) {
            try {
                $headers->setCookie(Cookie::fromString($value));
            } catch (InvalidArgumentException) {
                continue;
            }
        }
    }

    /**
     * The page's `Vary` names and the answer's, each once (case aside), in order; `*` stays alone
     *
     * @param list<string|null> $current
     *
     * @return list<string>
     */
    private static function merged(array $current, string $vary): array
    {
        $names = [];
        $known = [];
        foreach ([...$current, $vary] as $line) {
            foreach (explode(',', (string) $line) as $name) {
                $name = trim($name);
                if ($name === '' || isset($known[strtolower($name)])) {
                    continue;
                }
                if ($name === '*') {
                    return ['*'];
                }
                $known[strtolower($name)] = true;
                $names[] = $name;
            }
        }

        return $names;
    }
}
