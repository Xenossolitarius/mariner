<?php

declare(strict_types=1);

namespace Mariner\Laravel;

use RuntimeException;

/** The render service gave no answer to use: a timeout, a connection failure, an error status or another body */
final class RenderFailed extends RuntimeException
{
}
