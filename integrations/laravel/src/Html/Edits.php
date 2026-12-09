<?php

declare(strict_types=1);

namespace Mariner\Laravel\Html;

/** Replacements of parts of a document by offset, applied in one pass; they must not overlap */
final class Edits
{
    /** @var list<array{int, int, string}> */
    private array $edits = [];

    public function replace(int $start, int $end, string $text): void
    {
        $this->edits[] = [$start, $end, $text];
    }

    public function insert(int $at, string $text): void
    {
        $this->replace($at, $at, $text);
    }

    public function isEmpty(): bool
    {
        return $this->edits === [];
    }

    public function apply(string $html): string
    {
        return $this->applyRange($html, 0, strlen($html));
    }

    /**
     * The part of the document from `$from` to `$to` with the edits inside it applied (an insertion at `$to` belongs to
     * the part after it, but at the document's end to the last part): a streamed page writes its parts one by one
     */
    public function applyRange(string $html, int $from, int $to): string
    {
        $last = $to >= strlen($html);
        $edits = array_values(array_filter(
            $this->edits,
            fn (array $edit): bool => $edit[0] >= $from && $edit[1] <= $to && ($edit[0] < $to || $last),
        ));
        // Stable: insertions at one offset keep the order they were made in
        usort($edits, fn (array $a, array $b): int => [$a[0], $a[1]] <=> [$b[0], $b[1]]);
        $out = '';
        $at = $from;
        foreach ($edits as [$start, $end, $text]) {
            $out .= substr($html, $at, max(0, $start - $at)) . $text;
            $at = max($at, $end);
        }

        return $out . substr($html, $at, max(0, $to - $at));
    }
}
