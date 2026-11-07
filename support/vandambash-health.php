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

function vandambash_health_budget_seconds(): float
{
    return 3.0;
}

function vandambash_probe_budget(float $deadline): ?array
{
    $remaining = $deadline - microtime(true);
    if ($remaining < 0.4) {
        return null;
    }
    $connectSeconds = (int) max(1, min(2, (int) ceil($remaining)));
    $statementMs = (int) max(200, min(2000, (int) floor($remaining * 1000)));
    return ['connect_seconds' => $connectSeconds, 'statement_ms' => $statementMs];
}

function vandambash_postgres_endpoint(string $url): ?array
{
    $parts = parse_url($url);
    if (!is_array($parts)) {
        return null;
    }
    $scheme = strtolower((string) ($parts['scheme'] ?? ''));
    if ($scheme !== 'postgres' && $scheme !== 'postgresql') {
        return null;
    }
    $host = (string) ($parts['host'] ?? '');
    $database = ltrim((string) ($parts['path'] ?? ''), '/');
    if ($host === '' || $database === '') {
        return null;
    }
    $query = [];
    if (isset($parts['query'])) {
        parse_str((string) $parts['query'], $query);
    }
    $sslmode = (string) ($query['sslmode'] ?? (getenv('DATABASE_SSL') === 'false' ? 'disable' : 'require'));
    if (!in_array($sslmode, ['disable', 'allow', 'prefer', 'require', 'verify-ca', 'verify-full'], true)) {
        $sslmode = 'require';
    }
    return [
        'host' => $host,
        'port' => isset($parts['port']) ? (int) $parts['port'] : 5432,
        'database' => $database,
        'user' => rawurldecode((string) ($parts['user'] ?? '')),
        'password' => rawurldecode((string) ($parts['pass'] ?? '')),
        'sslmode' => $sslmode,
    ];
}

function vandambash_ping_pdo(string $url, float $deadline): bool
{
    $budget = vandambash_probe_budget($deadline);
    $endpoint = vandambash_postgres_endpoint($url);
    if ($budget === null || $endpoint === null) {
        return false;
    }
    $statementMs = $budget['statement_ms'];
    $dsn = 'pgsql:host=' . $endpoint['host']
        . ';port=' . $endpoint['port']
        . ';dbname=' . $endpoint['database']
        . ';sslmode=' . $endpoint['sslmode']
        . ';connect_timeout=' . $budget['connect_seconds']
        . ';options=-cstatement_timeout=' . $statementMs;
    try {
        $pdo = new PDO($dsn, $endpoint['user'], $endpoint['password'], [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_TIMEOUT => $budget['connect_seconds'],
        ]);
        $pdo->query('SET statement_timeout = ' . $statementMs);
        $pdo->query('SELECT 1');
        return true;
    } catch (Throwable $error) {
        return false;
    }
}

function vandambash_ping_pg(string $url, float $deadline): bool
{
    if (!function_exists('pg_connect')) {
        return false;
    }
    $budget = vandambash_probe_budget($deadline);
    $endpoint = vandambash_postgres_endpoint($url);
    if ($budget === null || $endpoint === null) {
        return false;
    }
    $statementMs = $budget['statement_ms'];
    $connectionString = 'postgresql://'
        . rawurlencode($endpoint['user']) . ':' . rawurlencode($endpoint['password'])
        . '@' . $endpoint['host'] . ':' . $endpoint['port'] . '/' . rawurlencode($endpoint['database'])
        . '?connect_timeout=' . $budget['connect_seconds']
        . '&sslmode=' . rawurlencode($endpoint['sslmode'])
        . '&options=' . rawurlencode('-cstatement_timeout=' . $statementMs . ' -clock_timeout=' . $statementMs);
    $connection = @pg_connect($connectionString);
    if ($connection === false) {
        return false;
    }
    $configured = @pg_query($connection, 'SET statement_timeout = ' . $statementMs);
    $result = $configured === false ? false : @pg_query($connection, 'SELECT 1');
    @pg_close($connection);
    return $result !== false;
}

function vandambash_ping_node(string $root, float $deadline): bool
{
    $budget = vandambash_probe_budget($deadline);
    $node = vandambash_node_binary();
    if ($budget === null || $node === null) {
        return false;
    }
    $connectMs = (int) min($budget['statement_ms'], $budget['connect_seconds'] * 1000);
    $statementMs = (int) $budget['statement_ms'];
    $script = <<<NODE
const connectMs = {$connectMs};
const statementMs = {$statementMs};
const { Client } = require('pg');
const ssl = process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false };
const client = new Client({
  connectionString: process.env.DATABASE_URL,
  connectionTimeoutMillis: connectMs,
  statement_timeout: statementMs,
  query_timeout: statementMs,
  ssl
});
const timer = setTimeout(() => process.exit(1), statementMs + connectMs);
timer.unref?.();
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
    $deadline = microtime(true) + min(vandambash_health_budget_seconds(), max(0.4, $deadline - microtime(true)));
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

function vandambash_ping_database(string $url, string $root, ?float $deadline = null): bool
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
    $deadline = $deadline ?? (microtime(true) + vandambash_health_budget_seconds());
    if (extension_loaded('pdo_pgsql') && vandambash_ping_pdo($url, $deadline)) {
        return true;
    }
    if (microtime(true) < $deadline && vandambash_ping_pg($url, $deadline)) {
        return true;
    }
    if (microtime(true) >= $deadline) {
        return false;
    }
    return vandambash_ping_node($root, $deadline);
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
    $failed = [];
    if (!$indexOk) {
        $failed[] = 'index';
    }
    if (!$databaseOk) {
        $failed[] = 'database';
    }
    if (!$sessionConfigured) {
        $failed[] = 'session_secret';
    }
    // Railway polls /health. The process is up whenever this runs. A dependency
    // miss stays in the JSON body; only a missing shell is broken enough for 503.
    return [
        'code' => $indexOk ? 200 : 503,
        'failed' => $failed,
        'payload' => [
            'status' => $failed === [] ? 'ok' : 'degraded',
            'product' => 'vandambash',
            'liveness' => 'ok',
            'readiness' => $failed === [] ? 'ready' : 'degraded',
            'index' => $indexOk ? 'readable' : 'missing',
            'database' => $database,
            'session_secret_configured' => $sessionConfigured,
        ],
    ];
}

function vandambash_log_failed_checks(array $failed): void
{
    foreach ($failed as $name) {
        if ($name !== 'index' && $name !== 'database' && $name !== 'session_secret') {
            continue;
        }
        error_log('vandambash health check failed: ' . $name);
    }
}

function vandambash_emit_health(string $root, ?callable $ping = null): void
{
    $result = vandambash_health_result($root, $ping);
    vandambash_log_failed_checks($result['failed']);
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
