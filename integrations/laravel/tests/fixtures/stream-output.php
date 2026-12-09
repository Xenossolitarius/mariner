<?php

// Served by `php -S` in StreamedModeTest: three parts 200 ms apart through StreamOutput, which must reach the client
// as they are written, `output_buffering` on or not

declare(strict_types=1);

require __DIR__ . '/../../vendor/autoload.php';

header('Content-Type: text/html; charset=utf-8');
$output = new Mariner\Laravel\StreamOutput();
foreach (['a', 'b', 'c'] as $part) {
    $output->write("<p>{$part}</p>\n");
    usleep(200000);
}
