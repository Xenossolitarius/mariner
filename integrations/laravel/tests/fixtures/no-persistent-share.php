<?php

declare(strict_types=1);

// PHP before 8.5, for RenderClient: no persistent curl share. Required in a test of its own process, before any call
// in the namespace resolved `function_exists`

namespace Mariner\Laravel;

function function_exists(string $name): bool
{
    return $name !== 'curl_share_init_persistent' && \function_exists($name);
}
