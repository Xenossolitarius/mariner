<?php

declare(strict_types=1);

namespace Mariner\Laravel;

use Illuminate\Http\Request;
use InvalidArgumentException;
use Symfony\Component\HttpFoundation\Cookie;
use Symfony\Component\HttpFoundation\Response;

/**
 * One page view's render state, scoped to the request: the context tokens the render service returned last (so every
 * call of the view renders with the same releases and cargo, and gives each app's head part once; one per call made in
 * parallel), the canary seed drawn for a visitor without one, and what the page's response still needs: the cookies
 * the service set and whether it must not be stored.
 */
final class PageView
{
    /** The canary seed's cookie, as the render service reads and sets it */
    public const SEED_COOKIE = 'mariner_seed';

    /** Its lifetime in seconds, as the service sets it (30 days) */
    public const SEED_MAX_AGE = 2592000;

    /** @var list<string> */
    public array $contexts = [];

    public bool $noStore = false;

    /** @var array<string, Cookie> by name */
    private array $cookies = [];

    private ?string $seed = null;

    /**
     * What a call sends as its `context`: nothing before the first call, the token of the one before, or the tokens of
     * the calls made in parallel (the service merges them)
     *
     * @return string|list<string>|null
     */
    public function context(): string|array|null
    {
        return match (count($this->contexts)) {
            0 => null,
            1 => $this->contexts[0],
            default => $this->contexts,
        };
    }

    /**
     * The seed every call of the page view sends for a visitor without a `mariner_seed` cookie (drawn once: 12 random
     * bytes as base64url, as the service draws one), so a canary splits every app's call with the same seed; null when
     * the visitor has one
     */
    public function seed(Request $request): ?string
    {
        if ($this->seed !== null) {
            return $this->seed;
        }
        if (self::hasSeed($request)) {
            return null;
        }

        return $this->seed = rtrim(strtr(base64_encode(random_bytes(12)), '+/', '-_'), '=');
    }

    /** The seed's cookie, as the service sets it, when the page view drew one */
    public function seedCookie(Request $request): ?Cookie
    {
        $seed = $this->seed($request);
        if ($seed === null) {
            return null;
        }

        return Cookie::create(
            self::SEED_COOKIE,
            $seed,
            time() + self::SEED_MAX_AGE,
            '/',
            null,
            $request->isSecure(),
            true,
            false,
            Cookie::SAMESITE_LAX,
        );
    }

    /**
     * Notes what calls returned: their context tokens in place of the ones before (each covers what it was sent), the
     * cookies (once by name) and `no-store` when any says so
     */
    public function record(RenderResult ...$results): void
    {
        $contexts = [];
        foreach ($results as $result) {
            if ($result->context !== null && $result->context !== '') {
                $contexts[] = $result->context;
            }
            if (strtolower(trim($result->cacheControl)) === 'no-store') {
                $this->noStore = true;
            }
            foreach ($result->cookies as $value) {
                try {
                    $cookie = Cookie::fromString($value);
                } catch (InvalidArgumentException) {
                    continue;
                }
                $this->cookies[$cookie->getName()] = $cookie;
            }
        }
        if ($contexts !== []) {
            $this->contexts = $contexts;
        }
    }

    /** @return list<Cookie> */
    public function cookies(): array
    {
        return array_values($this->cookies);
    }

    /**
     * Puts the cookies and `no-store` on the response (the cookies once); a stricter cache control only, never a
     * looser one
     */
    public function applyTo(Response $response): void
    {
        foreach ($this->cookies as $cookie) {
            $response->headers->setCookie($cookie);
        }
        $this->cookies = [];
        if ($this->noStore) {
            $response->headers->set('Cache-Control', 'no-store, private');
        }
    }

    /** The request has a seed cookie (in its bag, or in the Cookie header the service gets) */
    private static function hasSeed(Request $request): bool
    {
        if ($request->cookies->has(self::SEED_COOKIE)) {
            return true;
        }

        return preg_match('/(?:^|;)\s*' . self::SEED_COOKIE . '=/', (string) $request->headers->get('cookie')) === 1;
    }
}
