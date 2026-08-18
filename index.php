<?php
declare(strict_types=1);

/*
 * Optional PHP entry point for conventional PHP hosting.
 *
 * The main Railway deployment is still the Node/Express application. PHP can
 * prepare the initial browser-title configuration, but an HTTP response cannot
 * keep executing after the page is delivered, so index.html's tiny JavaScript
 * timer performs the visible, seamless browser-tab animation. This wrapper
 * deliberately changes document.title only; it does not replace the in-page
 * Windows-style title bar.
 */

function omerta_package_version(string $root): string
{
    $packagePath = $root . DIRECTORY_SEPARATOR . 'package.json';
    if (!is_file($packagePath) || !is_readable($packagePath)) {
        return '1.0.0';
    }

    $package = json_decode((string) file_get_contents($packagePath), true);
    $version = is_array($package) ? (string) ($package['version'] ?? '1.0.0') : '1.0.0';
    $version = preg_replace('/[^0-9A-Za-z._-]/', '', ltrim($version, 'vV')) ?: '1.0.0';
    return substr($version, 0, 40);
}

function omerta_title_config(string $root): array
{
    return [
        'version' => omerta_package_version($root),
        'domain' => 'illicit.page',
        'direction' => 'right',
        'tickMs' => 60,
        'binaryIllicit' => '01101001 01101100 01101100 01101001 01100011 01101001 01110100',
        'binaryOmerta' => '01101111 01101101 01100101 01110010 01110100 01100001',
    ];
}

function omerta_render_index(string $root): string
{
    $indexPath = $root . DIRECTORY_SEPARATOR . 'index.html';
    if (!is_file($indexPath) || !is_readable($indexPath)) {
        http_response_code(503);
        return '<!doctype html><html><head><meta charset="utf-8"><title>OMERTA unavailable</title></head><body>index.html is unavailable.</body></html>';
    }

    $html = (string) file_get_contents($indexPath);
    $jsonFlags = JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT;
    $config = json_encode(omerta_title_config($root), $jsonFlags);
    if (!is_string($config)) {
        $config = '{}';
    }

    $bootstrap = '<script>window.OMERTA_PHP_TITLE_CONFIG=' . $config . ';</script>';
    $closingHead = stripos($html, '</head>');
    if ($closingHead === false) {
        return $bootstrap . $html;
    }

    return substr($html, 0, $closingHead) . $bootstrap . "\n" . substr($html, $closingHead);
}

$root = __DIR__;
header('Content-Type: text/html; charset=utf-8');
header('Cache-Control: no-cache, no-store, must-revalidate');
header('X-Content-Type-Options: nosniff');
header('Referrer-Policy: strict-origin-when-cross-origin');

echo omerta_render_index($root);
