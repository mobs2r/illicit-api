import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const sqlPath = path.resolve(import.meta.dirname, '..', '..', 'supabase', 'migrations', '20261018160000_mushrum_cloud.sql');

// Stubs for objects this migration calls but does not create. The live
// database already has them (#188 creates core.account_roles). They exist
// here only so psql can parse and apply the file. This is not the live schema.
const stubSql = `
CREATE ROLE mushrum_reader NOLOGIN;
CREATE ROLE mushrum_ingest NOLOGIN;
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;

CREATE SCHEMA core;
CREATE SCHEMA mushrum;

CREATE TABLE core.accounts (
  illicit_id uuid PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL CHECK (status IN ('active', 'suspended', 'deleted')),
  is_staff boolean NOT NULL DEFAULT false
);

CREATE TABLE core.external_ids (
  kind text NOT NULL,
  external_id text NOT NULL,
  illicit_id uuid NOT NULL
);

CREATE TABLE core.product_accounts (
  product text NOT NULL,
  product_account_id text NOT NULL,
  illicit_id uuid NOT NULL,
  linked_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE core.account_roles (
  illicit_id uuid NOT NULL,
  role text NOT NULL,
  product text
);

CREATE TABLE core.audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  product text,
  actor_id uuid,
  action text,
  target_id uuid,
  detail jsonb
);

CREATE TABLE core.trust_scores (
  illicit_id uuid PRIMARY KEY,
  appeal_status text,
  appeal_at timestamptz,
  appeal_note text,
  review_status text,
  override_score numeric,
  override_reason text
);

CREATE FUNCTION core.effective_trust(p_illicit_id uuid)
RETURNS TABLE (score numeric, band text, review_status text, overridden boolean)
LANGUAGE sql STABLE AS $$
  SELECT NULL::numeric, NULL::text, 'none'::text, false WHERE false;
$$;

CREATE FUNCTION core.is_globally_banned(p_illicit_id uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false; $$;

CREATE FUNCTION core.audit(text, uuid, text, uuid, jsonb)
RETURNS void LANGUAGE plpgsql AS $$ BEGIN RETURN; END; $$;

CREATE FUNCTION core.appeal_trust(uuid, text)
RETURNS void LANGUAGE plpgsql AS $$ BEGIN RETURN; END; $$;

CREATE FUNCTION core.review_trust(
  p_illicit_id uuid,
  p_reviewer uuid,
  p_status text,
  p_note text,
  p_override numeric,
  p_override_reason text
) RETURNS void LANGUAGE plpgsql AS $$ BEGIN RETURN; END; $$;
`;

const fixtureSql = `
INSERT INTO core.accounts (illicit_id, status) VALUES
  ('11111111-1111-4111-8111-111111111111', 'active'),
  ('22222222-2222-4222-8222-222222222222', 'deleted'),
  ('33333333-3333-4333-8333-333333333333', 'suspended'),
  ('44444444-4444-4444-8444-444444444444', 'active'),
  ('55555555-5555-4555-8555-555555555555', 'active'),
  ('66666666-6666-4666-8666-666666666666', 'active');
INSERT INTO core.account_roles (illicit_id, role, product) VALUES
  ('11111111-1111-4111-8111-111111111111', 'owner', NULL),
  ('22222222-2222-4222-8222-222222222222', 'owner', NULL),
  ('33333333-3333-4333-8333-333333333333', 'owner', NULL),
  ('44444444-4444-4444-8444-444444444444', 'admin', 'omerta'),
  ('55555555-5555-4555-8555-555555555555', 'admin', 'mushrum'),
  ('66666666-6666-4666-8666-666666666666', 'moderator', NULL);
`;

function postgresBinDir() {
  const root = '/usr/lib/postgresql';
  let versions = [];
  try {
    versions = fs.readdirSync(root).filter(version => (
      fs.existsSync(path.join(root, version, 'bin', 'initdb'))
    ));
  } catch {
    versions = [];
  }
  versions.sort((a, b) => Number(b) - Number(a));
  if (versions.length) return path.join(root, versions[0], 'bin');
  const fromPath = spawnSync('which', ['initdb'], { encoding: 'utf8' });
  if (fromPath.status === 0 && fromPath.stdout.trim()) return path.dirname(fromPath.stdout.trim());
  return '';
}

function run(bin, args, env) {
  const result = spawnSync(bin, args, {
    encoding: 'utf8',
    env,
    timeout: 90_000
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${bin} ${args.join(' ')}\nstatus ${result.status}\n${result.stdout}\n${result.stderr}`);
  }
  return result.stdout;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

test('the migration parses and applies on a scratch postgres', { timeout: 120_000 }, async () => {
  const binDir = postgresBinDir();
  assert.ok(binDir, 'initdb is required so this test applies the migration instead of scanning it with a regex');
  for (const name of ['initdb', 'pg_ctl', 'psql']) {
    assert.ok(fs.existsSync(path.join(binDir, name)), `${name} missing in ${binDir}`);
  }
  const env = {
    ...process.env,
    PATH: `${binDir}:${process.env.PATH || ''}`,
    LC_ALL: 'C',
    PGOPTIONS: ''
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mushrum-pg-'));
  const data = path.join(dir, 'data');
  const socket = path.join(dir, 'socket');
  const log = path.join(dir, 'server.log');
  fs.mkdirSync(socket, { recursive: true });
  const port = await freePort();
  let started = false;
  const psql = path.join(binDir, 'psql');
  const psqlArgs = ['-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1'];

  try {
    run(path.join(binDir, 'initdb'), [
      '-D', data,
      '-U', 'postgres',
      '--auth=trust',
      '--locale=C',
      '--encoding=UTF8',
      '--no-instructions'
    ], env);
    run(path.join(binDir, 'pg_ctl'), [
      '-D', data,
      '-w',
      '-t', '60',
      '-l', log,
      'start',
      '-o', `-p ${port} -k ${socket} -c listen_addresses=127.0.0.1 -c unix_socket_directories=${socket}`
    ], env);
    started = true;

    const stub = path.join(dir, 'stub.sql');
    fs.writeFileSync(stub, stubSql);
    run(psql, [...psqlArgs, '-1', '-f', stub], env);
    run(psql, [...psqlArgs, '-1', '-f', sqlPath], env);

    const fixture = path.join(dir, 'fixture.sql');
    fs.writeFileSync(fixture, fixtureSql);
    run(psql, [...psqlArgs, '-1', '-f', fixture], env);
    assertApplied(psql, psqlArgs, env);

    run(psql, [...psqlArgs, '-1', '-f', sqlPath], env);
    assertApplied(psql, psqlArgs, env);

    const denied = spawnSync(psql, [...psqlArgs, '-c', `
      GRANT USAGE ON SCHEMA mushrum TO mushrum_reader;
      SET ROLE mushrum_reader;
      SELECT mushrum.console_role('11111111-1111-4111-8111-111111111111'::uuid);
    `], { encoding: 'utf8', env, timeout: 30_000 });
    assert.notEqual(denied.status, 0);
    assert.match(`${denied.stdout}\n${denied.stderr}`, /permission denied for function console_role/i);
  } finally {
    if (started) {
      spawnSync(path.join(binDir, 'pg_ctl'), ['-D', data, '-m', 'immediate', '-w', 'stop'], {
        encoding: 'utf8',
        env,
        timeout: 30_000
      });
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function assertApplied(psql, psqlArgs, env) {
  const stdout = run(psql, [...psqlArgs, '-At', '-c', `
    SELECT json_build_object(
      'owner', mushrum.console_role('11111111-1111-4111-8111-111111111111'),
      'deleted', mushrum.console_role('22222222-2222-4222-8222-222222222222'),
      'suspended', mushrum.console_role('33333333-3333-4333-8333-333333333333'),
      'omerta', mushrum.console_role('44444444-4444-4444-8444-444444444444'),
      'mushrum', mushrum.console_role('55555555-5555-4555-8555-555555555555'),
      'moderator', mushrum.console_role('66666666-6666-4666-8666-666666666666'),
      'reader_console', has_function_privilege('mushrum_reader', 'mushrum.console_role(uuid)', 'EXECUTE'),
      'reader_purge', has_function_privilege('mushrum_reader', 'mushrum.purge_expired()', 'EXECUTE'),
      'ingest_purge', has_function_privilege('mushrum_ingest', 'mushrum.purge_expired()', 'EXECUTE'),
      'reader_gate', has_function_privilege('mushrum_reader', 'core.mushrum_console_admin(text)', 'EXECUTE'),
      'public_console', has_function_privilege('public', 'mushrum.console_role(uuid)', 'EXECUTE'),
      'console_role', (
        SELECT json_build_object('owner', r.rolname, 'definer', p.prosecdef, 'config', p.proconfig)
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        JOIN pg_roles r ON r.oid = p.proowner
        WHERE n.nspname = 'mushrum' AND p.proname = 'console_role'
      ),
      'console_admin', (
        SELECT json_build_object('owner', r.rolname, 'definer', p.prosecdef, 'config', p.proconfig)
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        JOIN pg_roles r ON r.oid = p.proowner
        WHERE n.nspname = 'core' AND p.proname = 'mushrum_console_admin'
      )
    );
  `], env);
  const row = JSON.parse(stdout.trim());
  assert.equal(row.owner, 'owner');
  assert.equal(row.deleted, null);
  assert.equal(row.suspended, null);
  assert.equal(row.omerta, null);
  assert.equal(row.mushrum, 'admin');
  assert.equal(row.moderator, null);
  assert.equal(row.reader_console, false);
  assert.equal(row.reader_purge, false);
  assert.equal(row.ingest_purge, true);
  assert.equal(row.reader_gate, true);
  assert.equal(row.public_console, false);
  for (const fn of [row.console_role, row.console_admin]) {
    assert.equal(fn.owner, 'postgres');
    assert.equal(fn.definer, true);
    assert.deepEqual(fn.config, ['search_path=""']);
  }
}
