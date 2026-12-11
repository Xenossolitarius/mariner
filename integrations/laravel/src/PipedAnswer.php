<?php

declare(strict_types=1);

namespace Mariner\Laravel;

use GuzzleHttp\Handler\CurlMultiHandler;
use GuzzleHttp\Promise;
use GuzzleHttp\Promise\PromiseInterface;
use GuzzleHttp\TransferStats;
use Illuminate\Http\Client\ConnectionException;
use Illuminate\Http\Client\Response;
use Illuminate\Support\Str;
use Psr\Http\Message\ResponseInterface;
use Throwable;

/**
 * One call through the page endpoint's pipe while the middleware reads it (`RenderClient::pipe()`): its body written
 * into a `php://temp` sink as it arrives (Laravel's fakes write theirs into it at once), read from the last offset;
 * the transfer driven by ticking the call's own `CurlMultiHandler`. `first()` waits for the answer's headers and the
 * first bytes of its body within the timeout; `next()` gives what arrived since, for as long as the answer takes.
 *
 * @internal
 */
final class PipedAnswer
{
    /** Bytes of the sink already read */
    private int $read = 0;

    /** Its headers, once they came (`on_headers`), or the settled response's (a fake) */
    private ?ResponseInterface $head = null;

    /** What its promise gave (a Response or a Throwable), null while it runs */
    private mixed $settled = null;

    private ?PromiseInterface $promise = null;

    /**
     * How the transfer failed (curl's error), null while it did not: Laravel makes a failure after the headers a
     * Response (its exception carried one), so the transfer's statistics tell a break-off
     */
    private ?string $broken = null;

    /** When the first byte is due (microtime) */
    private readonly float $deadline;

    /** @param resource $sink */
    public function __construct(
        public readonly mixed $sink,
        private readonly ?CurlMultiHandler $handler,
        private readonly float $timeout,
    ) {
        $this->deadline = microtime(true) + $timeout;
    }

    public function __destruct()
    {
        $this->close();
    }

    /** The transfer, started */
    public function start(PromiseInterface $promise): void
    {
        $this->promise = $promise->then(
            function (mixed $value): void {
                $this->settled = $value ?? new RenderFailed('no answer');
            },
            function (mixed $reason): void {
                $this->settled = $reason instanceof Throwable ? $reason : new RenderFailed('no answer');
            },
        );
    }

    /** The call could not start */
    public function fail(Throwable $error): void
    {
        $this->settled = $error;
    }

    /** Its headers (`on_headers`) */
    public function headers(ResponseInterface $response): void
    {
        $this->head = $response;
    }

    /** The transfer's statistics (`on_stats`), once it ended: curl's error, if any */
    public function stats(TransferStats $stats): void
    {
        $errno = $stats->getHandlerErrorData();
        if (is_int($errno) && $errno !== 0) {
            $this->broken = (function_exists('curl_strerror') ? (string) curl_strerror($errno) : 'curl error')
                . " ({$errno})";
        }
    }

    /** The answer's headers (after `first()`) */
    public function head(): ResponseInterface
    {
        if ($this->head === null) {
            throw new RenderFailed('no answer yet');
        }

        return $this->head;
    }

    /**
     * The answer's first bytes, once its headers said a page (`200`, `text/html`) and its body began (with a fake,
     * once it settled), within the timeout; the transfer goes on
     *
     * @throws RenderFailed for no answer in time, a failed call, another status or type, or an empty answer
     */
    public function first(): string
    {
        while (true) {
            if ($this->head !== null && self::refused($this->head) === null) {
                $bytes = $this->unread();
                if ($bytes !== '') {
                    return $bytes;
                }
            }
            if ($this->settled !== null) {
                $settled = $this->settled;
                if (!$settled instanceof Response || ($this->broken !== null && $this->unread() === '')) {
                    throw $this->failure($settled);
                }
                $this->head ??= $settled->toPsrResponse();
                $refused = self::refused($this->head);
                if ($refused !== null) {
                    // An error status's `{ error }` named
                    $error = $this->head->getStatusCode() === 200 ? '' : self::errorOf($this->text());
                    throw new RenderFailed($refused . $error);
                }
                $bytes = $this->unread();
                if ($bytes === '') {
                    throw new RenderFailed('the answer is empty');
                }

                return $bytes;
            }
            if (microtime(true) >= $this->deadline) {
                $this->close();
                throw new RenderFailed("no answer within {$this->timeout} s");
            }
            $this->turn();
        }
    }

    /**
     * What arrived since the last read, waiting while nothing did; null once the answer is complete
     *
     * @throws RenderFailed when it broke off (what came before was given)
     */
    public function next(): ?string
    {
        while (true) {
            $bytes = $this->unread();
            if ($bytes !== '') {
                return $bytes;
            }
            if ($this->settled !== null) {
                if ($this->settled instanceof Response && $this->broken === null) {
                    return null;
                }
                throw $this->failure($this->settled);
            }
            $this->turn();
        }
    }

    /**
     * The rest of the answer, read to its end
     *
     * @throws RenderFailed when it broke off
     */
    public function rest(): string
    {
        $rest = '';
        while (($bytes = $this->next()) !== null) {
            $rest .= $bytes;
        }

        return $rest;
    }

    /** The transfer stopped where it is (its connection closed when it still runs) and the sink closed */
    public function close(): void
    {
        if ($this->settled === null && $this->promise !== null) {
            $this->settled = new RenderFailed('closed');
            $this->promise->cancel();
        }
        if (is_resource($this->sink)) {
            fclose($this->sink);
        }
    }

    /** One turn of the transfer: curl's multi handle ticked (it waits up to `RenderClient::POLL` for data) */
    private function turn(): void
    {
        if ($this->handler !== null) {
            $this->handler->tick();
        } else {
            $this->promise?->wait(false);
        }
        Promise\Utils::queue()->run();
    }

    /** What the sink holds past what was read */
    private function unread(): string
    {
        if (!is_resource($this->sink)) {
            return '';
        }
        $bytes = stream_get_contents($this->sink, -1, $this->read);
        if (!is_string($bytes)) {
            return '';
        }
        $this->read += strlen($bytes);

        return $bytes;
    }

    /** The sink's whole text (a refused answer's body) */
    private function text(): string
    {
        $text = is_resource($this->sink) ? stream_get_contents($this->sink, -1, 0) : false;

        return is_string($text) ? $text : '';
    }

    /** Why the headers refuse the answer: another status, or no page; null for a page */
    private static function refused(ResponseInterface $head): ?string
    {
        $status = $head->getStatusCode();
        if ($status !== 200) {
            return "the page endpoint answered {$status}";
        }
        $type = strtolower(trim(explode(';', $head->getHeaderLine('Content-Type'))[0]));

        return $type === 'text/html' ? null : "the answer is not a page (Content-Type: {$type})";
    }

    /** `: {error}` from a refused answer's JSON body (else its text, cut), `''` for none */
    private static function errorOf(string $body): string
    {
        $data = json_decode($body, true);
        $text = is_array($data) && is_string($data['error'] ?? null) ? $data['error'] : trim($body);

        return $text === '' ? '' : ': ' . Str::limit($text, 200);
    }

    /** What a settled failure is: no answer (before the first byte) or a break-off (after it) */
    private function failure(mixed $settled): RenderFailed
    {
        if ($settled instanceof RenderFailed) {
            return $settled;
        }
        $message = $this->broken ?? ($settled instanceof Throwable ? $settled->getMessage() : 'no answer');
        $previous = $settled instanceof Throwable ? $settled : null;
        if ($this->read > 0) {
            return new RenderFailed("the answer broke off: {$message}", 0, $previous);
        }
        if ($settled instanceof ConnectionException) {
            return new RenderFailed("no answer or no connection: {$message}", 0, $previous);
        }

        return new RenderFailed("the call failed: {$message}", 0, $previous);
    }
}
