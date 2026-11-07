<?php
declare(strict_types=1);

function vandambash_server_value(string $key): string
{
    $fromServer = $_SERVER[$key] ?? '';
    if (is_string($fromServer) && $fromServer !== '') {
        return $fromServer;
    }
    $fromEnv = getenv($key);
    return is_string($fromEnv) ? $fromEnv : '';
}

function vandambash_request_paths(): array
{
    $paths = [];
    foreach (['REQUEST_URI', 'REDIRECT_URL', 'HTTP_X_ORIGINAL_URI', 'UNENCODED_URL'] as $key) {
        $value = vandambash_server_value($key);
        if ($value === '') {
            continue;
        }
        $path = parse_url($value, PHP_URL_PATH);
        if (!is_string($path) || $path === '') {
            continue;
        }
        $trimmed = rtrim($path, '/');
        $paths[] = $trimmed === '' ? '/' : $trimmed;
    }
    return $paths;
}

function vandambash_is_health_request(): bool
{
    foreach (vandambash_request_paths() as $path) {
        if ($path === '/health' || $path === '/ready') {
            return true;
        }
    }
    return false;
}

function vandambash_node_binary(): ?string
{
    $path = (string) getenv('PATH');
    foreach (explode(PATH_SEPARATOR, $path) as $dir) {
        if ($dir === '') {
            continue;
        }
        $candidate = rtrim($dir, DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . 'node';
        if (is_executable($candidate)) {
            return $candidate;
        }
    }
    return null;
}

function vandambash_ping_pdo(string $url): bool
{
    $parts = parse_url($url);
    if (!is_array($parts)) {
        return false;
    }
    $scheme = strtolower((string) ($parts['scheme'] ?? ''));
    if ($scheme !== 'postgres' && $scheme !== 'postgresql') {
        return false;
    }
    $host = (string) ($parts['host'] ?? '');
    $database = ltrim((string) ($parts['path'] ?? ''), '/');
    if ($host === '' || $database === '') {
        return false;
    }
    $port = isset($parts['port']) ? (int) $parts['port'] : 5432;
    $user = rawurldecode((string) ($parts['user'] ?? ''));
    $password = rawurldecode((string) ($parts['pass'] ?? ''));
    $query = [];
    if (isset($parts['query'])) {
        parse_str((string) $parts['query'], $query);
    }
    $sslmode = (string) ($query['sslmode'] ?? (getenv('DATABASE_SSL') === 'false' ? 'disable' : 'require'));
    if (!in_array($sslmode, ['disable', 'allow', 'prefer', 'require', 'verify-ca', 'verify-full'], true)) {
        $sslmode = 'require';
    }
    $dsn = 'pgsql:host=' . $host . ';port=' . $port . ';dbname=' . $database . ';sslmode=' . $sslmode . ';connect_timeout=4';
    try {
        $pdo = new PDO($dsn, $user, $password, [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_TIMEOUT => 4,
        ]);
        $pdo->query('SELECT 1');
        return true;
    } catch (Throwable $error) {
        return false;
    }
}

function vandambash_ping_node(string $root): bool
{
    $node = vandambash_node_binary();
    if ($node === null) {
        return false;
    }
    $script = <<<'NODE'
const { Client } = require('pg');
const ssl = process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false };
const client = new Client({
  connectionString: process.env.DATABASE_URL,
  connectionTimeoutMillis: 4000,
  statement_timeout: 4000,
  ssl
});
client.connect()
  .then(() => client.query('SELECT 1'))
  .then(() => client.end())
  .then(() => process.exit(0))
  .catch(() => {
    client.end().catch(() => {});
    process.exit(1);
  });
NODE;
    $pipes = [];
    $process = proc_open([$node, '-'], [
        0 => ['pipe', 'r'],
        1 => ['pipe', 'w'],
        2 => ['pipe', 'w'],
    ], $pipes, $root, null);
    if (!is_resource($process)) {
        return false;
    }
    fwrite($pipes[0], $script);
    fclose($pipes[0]);
    stream_set_blocking($pipes[1], false);
    stream_set_blocking($pipes[2], false);
    $deadline = microtime(true) + 5;
    $status = proc_get_status($process);
    while ($status['running'] && microtime(true) < $deadline) {
        stream_get_contents($pipes[1]);
        stream_get_contents($pipes[2]);
        usleep(50000);
        $status = proc_get_status($process);
    }
    if ($status['running']) {
        proc_terminate($process);
    }
    stream_get_contents($pipes[1]);
    stream_get_contents($pipes[2]);
    fclose($pipes[1]);
    fclose($pipes[2]);
    $exit = proc_close($process);
    return $exit === 0;
}

function vandambash_ping_database(string $url, string $root): bool
{
    if (PHP_SAPI === 'cli') {
        $override = getenv('VANDAMBASH_HEALTH_PING');
        if ($override === 'ok') {
            return true;
        }
        if ($override === 'fail') {
            return false;
        }
    }
    if ($url === '') {
        return false;
    }
    if (extension_loaded('pdo_pgsql') && vandambash_ping_pdo($url)) {
        return true;
    }
    if (function_exists('pg_connect')) {
        $connection = @pg_connect($url);
        if ($connection !== false) {
            $result = @pg_query($connection, 'SELECT 1');
            @pg_close($connection);
            if ($result !== false) {
                return true;
            }
        }
    }
    return vandambash_ping_node($root);
}

function vandambash_health_result(string $root, ?callable $ping = null): array
{
    $indexPath = $root . DIRECTORY_SEPARATOR . 'index.html';
    $indexOk = is_file($indexPath) && is_readable($indexPath) && (int) filesize($indexPath) > 0;
    $sessionConfigured = trim((string) getenv('SESSION_SECRET')) !== '';
    $databaseUrl = trim((string) getenv('DATABASE_URL'));
    if ($databaseUrl === '') {
        $database = 'unconfigured';
        $databaseOk = false;
    } else {
        $probe = $ping ?? static fn (string $url, string $directory): bool => vandambash_ping_database($url, $directory);
        $databaseOk = $probe($databaseUrl, $root) === true;
        $database = $databaseOk ? 'connected' : 'unreachable';
    }
    $ready = $indexOk && $databaseOk && $sessionConfigured;
    return [
        'code' => $ready ? 200 : 503,
        'payload' => [
            'status' => $ready ? 'ok' : 'degraded',
            'product' => 'vandambash',
            'liveness' => 'ok',
            'readiness' => $ready ? 'ready' : 'degraded',
            'index' => $indexOk ? 'readable' : 'missing',
            'database' => $database,
            'session_secret_configured' => $sessionConfigured,
        ],
    ];
}

function vandambash_emit_health(string $root, ?callable $ping = null): void
{
    $result = vandambash_health_result($root, $ping);
    $body = json_encode($result['payload'], JSON_UNESCAPED_SLASHES);
    if (!is_string($body)) {
        $body = '{"status":"degraded","product":"vandambash","readiness":"degraded"}';
        $result['code'] = 503;
    }
    if (PHP_SAPI !== 'cli') {
        http_response_code($result['code']);
        header('Content-Type: application/json; charset=utf-8');
        header('Cache-Control: no-store');
        header('X-Content-Type-Options: nosniff');
    }
    echo $body;
}
