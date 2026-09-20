<?php
declare(strict_types=1);

header('Content-Type: text/html; charset=utf-8');
header('Cache-Control: no-cache');
header('X-Content-Type-Options: nosniff');
header('Referrer-Policy: strict-origin-when-cross-origin');

$page = __DIR__ . DIRECTORY_SEPARATOR . 'index.html';
if (!is_file($page) || !is_readable($page)) {
    http_response_code(503);
    echo '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Illicit Corporation unavailable</title></head><body>Site temporarily unavailable.</body></html>';
    exit;
}

readfile($page);
