<?php

declare(strict_types=1);

namespace Mariner\Laravel\Facades;

use Illuminate\Support\Facades\Facade;
use Illuminate\Support\HtmlString;

/**
 * @method static HtmlString tag(string $app, mixed $props = null, array<string|int, mixed>|string $options = [])
 * @method static HtmlString island(string $app, mixed $props = null, array<string|int, mixed>|string $options = [])
 * @method static void cargo(string|array<string, mixed> $app, mixed $data = null)
 *
 * @see \Mariner\Laravel\Mariner
 */
final class Mariner extends Facade
{
    protected static function getFacadeAccessor(): string
    {
        return \Mariner\Laravel\Mariner::class;
    }
}
