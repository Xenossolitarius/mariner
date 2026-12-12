<?php

declare(strict_types=1);

namespace Mariner\Laravel;

use Illuminate\Http\Request;
use InvalidArgumentException;
use JsonException;
use Symfony\Component\HttpFoundation\Cookie;
use Symfony\Component\HttpFoundation\Response;

/**
 * One page view's render state, scoped to the request: the context tokens the render service returned last (so every
 * call of the view renders with the same releases and cargo, and gives each app's head part once; one per call made in
 * parallel), the canary seed drawn for a visitor without one, the cargo the backend gives the apps
 * (`Mariner::cargo()`) and the apps whose cargo script the page has, and what the page's response still needs: the
 * cookies the service set, whether it must not be stored and where an island redirected it.
 */
final class PageView
{
    /** The canary seed's cookie, as the render service reads and sets it */
    public const SEED_COOKIE = 'mariner_seed';

    /** Its lifetime in seconds, as the service sets it (30 days) */
    public const SEED_MAX_AGE = 2592000;

    /** How a cargo value is read as JSON (as the props are) */
    private const JSON = JSON_UNESCAPED_UNICODE
        | JSON_UNESCAPED_SLASHES
        | JSON_PRESERVE_ZERO_FRACTION
        | JSON_INVALID_UTF8_SUBSTITUTE
        | JSON_THROW_ON_ERROR;

    /** An embedded cargo script, as the render service writes it: its app */
    private const CARGO_SCRIPT = '/<script\b[^>]*?\sdata-mariner="cargo"[^>]*?\sdata-app="([^"]*)"/i';

    /** @var list<string> */
    public array $contexts = [];

    public bool $noStore = false;

    /** @var array<string, Cookie> by name */
    private array $cookies = [];

    private ?string $seed = null;

    private ?string $location = null;

    /** @var array<string, mixed> each app's cargo (`Mariner::cargo()`), as JSON reads it back */
    private array $cargo = [];

    /** @var array<string, true> the apps whose cargo script the page has: an answer's head brought it, or Mariner wrote it */
    private array $embedded = [];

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

    /**
     * Whether a render call of the page view went before (`Mariner::island()`): its context, or a seed it drew. The
     * pipe carries neither, so such a page keeps the render form
     */
    public function calledBefore(): bool
    {
        return $this->contexts !== [] || $this->seed !== null;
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

    /**
     * An island redirected while it rendered (`mariner.island_redirects`): the first one with somewhere to go makes
     * the page's redirect. A URL of the page's own origin is its path, another http(s) one stays; the page's own URL is
     * nowhere to go
     */
    public function redirect(string $target, Request $request): void
    {
        $this->location ??= self::locationOf($target, $request);
    }

    /** Where the page redirects (`redirect()`); null when no island redirected it */
    public function location(): ?string
    {
        return $this->location;
    }

    private static function locationOf(string $target, Request $request): ?string
    {
        $to = parse_url($target);
        $page = parse_url($request->fullUrl());
        if (!is_array($to) || !is_array($page)) {
            return null;
        }
        $scheme = strtolower($to['scheme'] ?? $page['scheme'] ?? '');
        if (($scheme !== 'http' && $scheme !== 'https') || (isset($to['scheme']) && !isset($to['host']))) {
            return null;
        }
        $origin = static fn (array $url): string => strtolower($url['host'] ?? '') . ':' . ($url['port'] ?? '');
        if (isset($to['host']) && ($scheme !== ($page['scheme'] ?? '') || $origin($to) !== $origin($page))) {
            return $target;
        }
        // One slash: `//host/…` in a Location is another host's
        $path = static fn (array $url): string => '/' . ltrim($url['path'] ?? '', '/\\')
            . (isset($url['query']) ? "?{$url['query']}" : '');
        if ($path($to) === $path($page)) {
            return null;
        }

        return $path($to) . (isset($to['fragment']) ? "#{$to['fragment']}" : '');
    }

    /**
     * The cargo of an app for this page view, in place of what its cargo would run (cargo mode `page`, `runtime` or
     * `inline`): sent with each call that has its islands, and embedded in the page once. A later one replaces it for
     * the calls not made yet. Null is a value (the app's cargo is null).
     *
     * @throws InvalidArgumentException for no app's name, or a value JSON cannot write
     */
    public function giveCargo(string $app, mixed $data): void
    {
        if (preg_match('/^[^\s\/?#]+$/', $app) !== 1) {
            throw new InvalidArgumentException("Mariner: \"{$app}\" is no app's name");
        }
        try {
            $this->cargo[$app] = json_decode(json_encode($data, self::JSON), false, 512, JSON_THROW_ON_ERROR);
        } catch (JsonException $error) {
            throw new InvalidArgumentException(
                "Mariner: the cargo of {$app} must encode as JSON ({$error->getMessage()})",
            );
        }
    }

    /**
     * Each app's cargo, by app (`Mariner::cargo()`)
     *
     * @return array<string, mixed>
     */
    public function cargo(): array
    {
        return $this->cargo;
    }

    /** Notes the apps whose cargo script a head part holds (the render service embedded it) */
    public function noteEmbedded(string $head): void
    {
        if ($head === '' || preg_match_all(self::CARGO_SCRIPT, $head, $found) === 0) {
            return;
        }
        foreach ($found[1] as $app) {
            $this->embedded[html_entity_decode($app, ENT_QUOTES | ENT_HTML5, 'UTF-8')] = true;
        }
    }

    /**
     * The cargo scripts the page still lacks, of the apps given cargo (or of `$apps` among them), as the render service
     * writes them (`embeddedCargo`): noted as in the page from now on
     *
     * @param list<string>|null $apps
     */
    public function cargoScripts(?array $apps = null, ?string $nonce = null): string
    {
        $scripts = '';
        foreach ($this->cargo as $app => $data) {
            $app = (string) $app;
            if (isset($this->embedded[$app]) || ($apps !== null && !in_array($app, $apps, true))) {
                continue;
            }
            $this->embedded[$app] = true;
            $scripts .= self::cargoScript($app, $data, $nonce);
        }

        return $scripts;
    }

    /**
     * `<script type="application/json" data-mariner="cargo" data-app="{app}">`: an app's cargo as its browser code
     * reads it, its JSON never ending the script (`<`, U+2028 and U+2029 escaped)
     */
    public static function cargoScript(string $app, mixed $data, ?string $nonce = null): string
    {
        $json = str_replace(
            ['<', "\u{2028}", "\u{2029}"],
            ['\\u003c', '\\u2028', '\\u2029'],
            json_encode($data, self::JSON),
        );
        $nonce = $nonce === null || $nonce === '' ? '' : ' nonce="' . self::escape($nonce) . '"';

        return '<script type="application/json" data-mariner="cargo" data-app="' . self::escape($app) . "\"{$nonce}>"
            . $json . '</script>';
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

    private static function escape(string $value): string
    {
        return htmlspecialchars($value, ENT_QUOTES | ENT_SUBSTITUTE | ENT_HTML5, 'UTF-8');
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
