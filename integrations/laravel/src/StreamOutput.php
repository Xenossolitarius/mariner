<?php

declare(strict_types=1);

namespace Mariner\Laravel;

/**
 * Where a streamed page goes: each part echoed and flushed to the client at once, as Laravel's own `eventStream()`
 * does (`ob_flush()` when the buffer allows it, then `flush()`), so `output_buffering` may stay on. Under PHPUnit it
 * does not flush, so `TestResponse::streamedContent()` reads the whole page.
 */
class StreamOutput
{
    public function __construct(private readonly bool $flushes = true)
    {
    }

    /** Whether PHP compresses the output (`zlib.output_compression`, `ob_gzhandler`), which holds a stream back */
    public function compressed(): bool
    {
        $zlib = strtolower(trim((string) ini_get('zlib.output_compression')));
        if ($zlib !== '' && $zlib !== '0' && $zlib !== 'off') {
            return true;
        }
        $handlers = ob_list_handlers();

        return in_array('ob_gzhandler', $handlers, true) || in_array('zlib output compression', $handlers, true);
    }

    public function write(string $part): void
    {
        if ($part === '') {
            return;
        }
        echo $part;
        if (!$this->flushes) {
            return;
        }
        if (ob_get_level() > 0 && (ob_get_status()['flags'] & PHP_OUTPUT_HANDLER_FLUSHABLE) !== 0) {
            ob_flush();
        }
        flush();
    }
}
