<?php

declare(strict_types=1);

namespace Mariner\Laravel;

use GuzzleHttp\Promise\PromiseInterface;
use Psr\Http\Message\ResponseInterface;

/**
 * One streamed call of a page view while `RenderClient::streamCalls()` reads it: the stream its body is written into
 * (a `php://temp` resource, which Laravel's fakes write into too), how much of it has been read, whether its headers
 * came and said a stream, and how it ended.
 *
 * @internal
 */
final class StreamedCall
{
    /** Bytes of the sink already read */
    public int $read = 0;

    /** What came after the last complete line */
    public string $buffer = '';

    /** Its headers came (a real transfer): its lines are read as they arrive. False with a fake, read at the end */
    public bool $streaming = false;

    /** Why its headers refused it (a status, a type), null while they are fine or not here */
    public ?string $refused = null;

    /** What its promise gave (a Response or a Throwable), null while it runs */
    public mixed $settled = null;

    public ?PromiseInterface $promise = null;

    /** @var array<string, mixed>|RenderFailed|null its end line, or its failure */
    public array|RenderFailed|null $end = null;

    /** @param resource $sink */
    public function __construct(public readonly mixed $sink)
    {
    }

    /** Its headers (`on_headers`): a `200` NDJSON stream is read as it arrives, anything else at the end */
    public function headers(ResponseInterface $response): void
    {
        $status = $response->getStatusCode();
        $type = strtolower(trim(explode(';', $response->getHeaderLine('Content-Type'))[0]));
        $this->refused = match (true) {
            $status !== 200 => "the service answered {$status}",
            $type !== RenderClient::NDJSON => "the service answered {$type}, not a stream (it needs a mariner-fe that "
                . 'streams)',
            default => null,
        };
        $this->streaming = $this->refused === null;
    }

    /** What the sink holds past what was read */
    public function unread(): string
    {
        $text = stream_get_contents($this->sink, -1, $this->read);
        if (!is_string($text)) {
            return '';
        }
        $this->read += strlen($text);

        return $text;
    }

    /** The sink's whole text (a refused answer's body) */
    public function text(): string
    {
        $text = stream_get_contents($this->sink, -1, 0);

        return is_string($text) ? $text : '';
    }
}
