import test from 'node:test';
import assert from 'node:assert/strict';
import { X509Certificate } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { databaseConnection } from '../src/db.js';

const root = path.resolve(import.meta.dirname, '..');
const repo = path.resolve(root, '..');
const sqlPath = path.join(repo, 'supabase', 'migrations', '20261018160000_mushrum_cloud.sql');
const sql = fs.readFileSync(sqlPath, 'utf8');
const srcDir = path.join(root, 'src');
const srcFiles = Object.fromEntries(fs.readdirSync(srcDir).map(name => [name, fs.readFileSync(path.join(srcDir, name), 'utf8')]));
const src = Object.values(srcFiles).join('\n');

function functionBody(name) {
  const marker = `FUNCTION ${name}`;
  let start = 0;
  let found = -1;
  while (start < sql.length) {
    start = sql.indexOf(marker, start);
    if (start === -1) break;
    if (sql.slice(Math.max(0, start - 5), start) !== 'DROP ') {
      found = start;
      break;
    }
    start += marker.length;
  }
  assert.notEqual(found, -1, name);
  const end = sql.indexOf('$$;', found);
  assert.notEqual(end, -1, name);
  return sql.slice(found, end);
}

test('find_account does not create core.accounts and cloud lookup does not call resolve_account', () => {
  const find = functionBody('core.find_account');
  assert.doesNotMatch(find, /insert\s+into\s+core\.accounts/i);
  assert.match(find, /external_ids/);
  assert.match(find, /product_accounts/);
  assert.match(sql, /Never inserts/);
  assert.doesNotMatch(sql, /perform\s+core\.resolve_account|select\s+core\.resolve_account/i);
  assert.doesNotMatch(sql, /GRANT EXECUTE ON FUNCTION core\.cloud_public_trust/);
  assert.doesNotMatch(src, /resolve_account/);
  assert.doesNotMatch(srcFiles['app.js'], /request\.ip|x-forwarded-for/);
  assert.doesNotMatch(src, /x-forwarded-for/);
  assert.match(srcFiles['admin.js'], /request\.ip/);
});

test('cloud lookup is security definer, pins search_path, and audits without the steam id', () => {
  for (const name of [
    'core.find_account',
    'core.cloud_public_trust',
    'core.cloud_lookup',
    'core.sharing_state',
    'core.set_sharing_pref',
    'core.appeal_trust_for_product'
  ]) {
    const body = functionBody(name);
    assert.match(body, /SECURITY DEFINER/);
    assert.match(body, /SET search_path = core, pg_temp/);
  }
  const lookup = functionBody('core.cloud_lookup');
  assert.match(lookup, /core\.effective_trust|cloud_public_trust/);
  assert.match(lookup, /core\.is_globally_banned|cloud_public_trust/);
  assert.match(lookup, /core\.audit\(/);
  assert.match(lookup, /'no_data'/);
  assert.doesNotMatch(lookup, /opt_out|opted_out|p_steam_id64'\s*,/);
  assert.match(lookup, /'subject', p_subject_hash/);
  assert.doesNotMatch(functionBody('core.cloud_public_trust'), /GRANT EXECUTE ON FUNCTION core\.cloud_public_trust/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION core\.cloud_lookup\(text, boolean, text, text\) TO mushrum_reader/);
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /REVOKE ALL ON TABLE %s FROM %I/);
});

test('console admin reads account_roles and denies when that read cannot be done', () => {
  const gate = functionBody('core.mushrum_console_admin');
  const role = functionBody('mushrum.console_role');
  assert.match(gate, /to_regclass\('core\.account_roles'\)/);
  assert.match(gate, /mushrum\.console_role\(v_id\)/);
  assert.match(gate, /COALESCE\(v_role IN \('owner', 'admin'\), false\)/);
  assert.doesNotMatch(gate, /FROM core\.account_roles/);
  assert.match(role, /FROM core\.account_roles ar/);
  assert.match(role, /JOIN core\.accounts a/);
  assert.match(role, /a\.status = 'active'/);
  assert.doesNotMatch(role, /<> 'deleted'/);
  assert.match(role, /ar\.role IN \('owner', 'admin'\)/);
  assert.match(role, /ar\.product IS NULL OR ar\.product = 'mushrum'/);
  assert.doesNotMatch(role, /omerta/);
  assert.match(role, /SECURITY DEFINER/);
  assert.match(role, /SET search_path = ''/);
  assert.match(role, /RETURN NULL/);
  assert.doesNotMatch(role, /is_staff/);
  assert.doesNotMatch(role, /has_role\(/);
  assert.match(gate, /fallback := 'roles_missing'/);
  assert.match(gate, /fallback := 'roles_error'/);
  assert.match(gate, /allowed := false/);
  assert.match(gate, /SECURITY DEFINER/);
  assert.match(gate, /SET search_path = ''/);
  assert.doesNotMatch(gate, /p_owner_ids|v_id = ANY/);
  assert.doesNotMatch(gate, /has_role/);
  assert.doesNotMatch(gate, /is_staff/);
  assert.doesNotMatch(sql, /is_staff/);
  assert.doesNotMatch(sql, /p_owner_ids/);
  assert.doesNotMatch(sql, /ILLICIT_OWNER/);
  assert.doesNotMatch(sql, /b306bd00-43e4-46a2-a6b2-919b192f6145/);
  assert.doesNotMatch(sql, /has_role\(/);
  assert.match(sql, /apply 20261018153000 first/);
  assert.match(sql, /DROP FUNCTION IF EXISTS core\.mushrum_console_admin\(text, uuid\[\]\)/);
  assert.doesNotMatch(sql, /GRANT EXECUTE ON FUNCTION core\.mushrum_require_admin/);
  for (const name of [
    'mushrum.admin_issue_key',
    'mushrum.admin_revoke_key',
    'mushrum.admin_rotate_key',
    'mushrum.admin_set_quota',
    'mushrum.admin_create_operator',
    'mushrum.admin_set_operator_status',
    'core.admin_resolve_appeal',
    'core.admin_resolve_dispute',
    'core.admin_open_dispute',
    'core.admin_open_session'
  ]) {
    const body = functionBody(name);
    assert.match(body, /mushrum_require_admin\(p_account_id\)/);
    assert.doesNotMatch(body, /p_owner_ids/);
    assert.match(body, /core\.audit\(/);
    assert.match(body, /SECURITY DEFINER/);
    assert.match(body, /SET search_path = /);
    assert.doesNotMatch(body, /insert\s+into\s+core\.accounts/i);
  }
  const appeal = functionBody('core.admin_resolve_appeal');
  const lockAt = appeal.indexOf('FOR UPDATE');
  const callAt = appeal.indexOf('PERFORM core.review_trust');
  assert.ok(lockAt > -1 && lockAt < callAt);
  assert.match(appeal, /SELECT t\.override_score, t\.override_reason/);
  assert.match(appeal, /appeal_status = 'open'/);
  assert.match(appeal, /p_illicit_id => p_illicit_id/);
  assert.match(appeal, /p_reviewer => v_admin/);
  assert.match(appeal, /p_status => 'cleared'/);
  assert.match(appeal, /p_override => v_override/);
  assert.match(appeal, /p_override_reason => v_override_reason/);
  assert.doesNotMatch(appeal, /p_override => NULL/);
  assert.doesNotMatch(appeal, /p_clear_override\s*=>/);
  assert.doesNotMatch(appeal, /not staff/);
  assert.doesNotMatch(functionBody('mushrum.admin_list_operators'), /key_hash/);
  assert.match(sql, /scopes <@ ARRAY\['id:read', 'trust:read'\]/);
  assert.match(functionBody('mushrum.consume_operator_nonce'), /interval '300 seconds'/);
  assert.match(functionBody('mushrum.consume_operator_nonce'), /unique_violation/);
  assert.match(sql, /nonce text PRIMARY KEY/);
  assert.doesNotMatch(sql, /PRIMARY KEY \(key_id, nonce\)/);
  assert.match(sql, /CREATE UNIQUE INDEX IF NOT EXISTS operator_keys_public_key_key/);
  assert.match(functionBody('mushrum.admin_issue_key'), /k\.public_key = p_public_key/);
  assert.match(functionBody('mushrum.admin_issue_key'), /k\.key_id <> p_key_id/);
  assert.match(functionBody('mushrum.admin_rotate_key'), /k\.public_key = p_new_public_key/);
  assert.match(functionBody('mushrum.admin_rotate_key'), /k\.key_id <> p_new_key_id/);
  assert.match(functionBody('mushrum.purge_expired'), /console_tickets/);
  assert.match(functionBody('mushrum.purge_expired'), /interval '300 seconds'/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION mushrum\.purge_expired\(\) TO mushrum_ingest/);
  assert.match(functionBody('core.sharing_pref_history_immutable'), /SET search_path = core, pg_temp/);
  assert.match(sql, /'core\.set_sharing_pref\(text,text,boolean\)'/);
  assert.match(sql, /'core\.cloud_lookup\(text,boolean,text,text\)'/);
  assert.match(sql, /'core\.find_account\(text,text\)'/);
  assert.match(sql, /'mushrum\.operator_key_auth\(text\)'/);
  assert.match(sql, /'mushrum\.consume_operator_quota\(text\)'/);
  assert.match(sql, /'core\.cloud_public_trust\(uuid\)'/);
  assert.match(sql, /'core\.admin_resolve_appeal\(text,uuid,text,text\)'/);
  assert.match(sql, /ARRAY\['anon', 'authenticated', 'service_role'\]/);
  assert.match(sql, /ALTER FUNCTION core\.appeal_trust\(uuid, text\) OWNER TO postgres/);
  assert.match(sql, /ALTER FUNCTION %s OWNER TO postgres/);
  assert.match(sql, /ALTER TABLE %s OWNER TO postgres/);
  assert.match(sql, /psql -1 -v ON_ERROR_STOP=1 -f/);
  assert.doesNotMatch(sql, /key_hash/);
  assert.doesNotMatch(functionBody('core.admin_list_appeals'), /components|external_ids|product_accounts/);
  assert.match(functionBody('core.admin_resolve_dispute'), /mushrum_cloud,\s*false|mushrum_cloud = false/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS core\.sharing_disputes/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION core\.mushrum_console_admin\(text\) TO mushrum_reader/);
  assert.match(sql, /REVOKE ALL ON FUNCTION mushrum\.console_role\(uuid\) FROM PUBLIC/);
  assert.match(sql, /REVOKE ALL ON FUNCTION mushrum\.console_role\(uuid\) FROM mushrum_reader/);
  assert.match(sql, /REVOKE ALL ON FUNCTION mushrum\.purge_expired\(\) FROM mushrum_reader/);
  assert.doesNotMatch(sql, /GRANT EXECUTE ON FUNCTION mushrum\.console_role/);
  assert.doesNotMatch(sql, /GRANT EXECUTE ON FUNCTION mushrum\.purge_expired\(\) TO mushrum_reader/);
  assert.match(sql, /'console_role'/);
  assert.match(sql, /core\.sharing_disputes/);
});

test('the migration is idempotent, sets lock timeouts, and is not executed at boot', () => {
  assert.equal(path.basename(sqlPath), '20261018160000_mushrum_cloud.sql');
  assert.ok('20261018160000_mushrum_cloud.sql' > '20261018153000_core_account_roles.sql');
  assert.match(sql, /SET LOCAL lock_timeout = '3s'/);
  assert.match(sql, /SET LOCAL statement_timeout = '60s'/);
  assert.doesNotMatch(sql, /^\s*BEGIN;/m);
  assert.doesNotMatch(sql, /^\s*COMMIT;/m);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION/);
  assert.doesNotMatch(src, /CREATE TABLE|supabase\/migrations|mushrum-cloud\.sql/);
  assert.doesNotMatch(src, /readFileSync\([^)]*sql/);
  assert.doesNotMatch(srcFiles['server.js'], /query\(|pool\.query|CREATE /);
});

test('lookups share one projection read and do not create rows or return a timestamp', () => {
  const lookup = functionBody('core.cloud_lookup');
  const readAt = lookup.indexOf('FROM core.cloud_public_trust(v_probe)');
  const dataAt = lookup.indexOf("outcome := 'data'");
  const emptyAt = lookup.indexOf("outcome := 'no_data'");
  const returnAt = lookup.indexOf('RETURN NEXT');
  assert.ok(readAt > -1 && readAt < dataAt && dataAt < emptyAt && emptyAt < returnAt);
  assert.equal(lookup.indexOf('RETURN NEXT'), lookup.lastIndexOf('RETURN NEXT'));
  assert.doesNotMatch(lookup, /insert\s+into/i);
  assert.doesNotMatch(lookup, /last_updated/);
  assert.doesNotMatch(functionBody('core.find_account'), /insert\s+into/i);
  assert.doesNotMatch(functionBody('core.sharing_state'), /last_updated/);
  assert.match(functionBody('core.sharing_state'), /core\.cloud_public_trust\(v_probe\)/);
  assert.match(src, /select outcome, band, score_bucket, review_status, has_active_global_ban from core\.cloud_lookup/);
  assert.doesNotMatch(src, /last_updated/);
});

test('console tickets are stored, single-use, account-bound, and capped at 60 seconds', () => {
  const issue = functionBody('mushrum.issue_console_ticket');
  assert.match(issue, /mushrum_require_admin\(p_account_id\)/);
  assert.doesNotMatch(issue, /p_owner_ids/);
  assert.match(issue, /p_expires_at > now\(\) \+ interval '60 seconds'/);
  assert.match(issue, /INSERT INTO mushrum\.console_tickets/);
  const consume = functionBody('mushrum.consume_console_ticket');
  assert.match(consume, /mushrum_require_admin\(p_account_id\)/);
  assert.doesNotMatch(consume, /p_owner_ids/);
  assert.match(consume, /used_at IS NULL/);
  assert.match(consume, /expires_at > now\(\)/);
  assert.match(consume, /account_id = p_account_id/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS mushrum\.console_tickets/);
  assert.match(sql, /jti ~ '\^\[a-f0-9\]\{32\}\$'/);
  assert.match(srcFiles['admin.js'], /consoleTicketSecret/);
  assert.match(srcFiles['admin.js'], /TICKET_MS = 60 \* 1000/);
  assert.match(srcFiles['admin.js'], /createRateLimiter\(\{ limit: 60/);
  assert.match(srcFiles['admin.js'], /\/v1\/admin/);
  assert.match(srcFiles['admin.js'], /admin:ip:/);
  assert.match(srcFiles['app.js'], /consentProductLimit = createRateLimiter\(\{ limit: 1200/);
  assert.match(srcFiles['app.js'], /consentAccountLimit = createRateLimiter\(\{ limit: 30/);
  assert.match(srcFiles['app.js'], /optOutLimit = createRateLimiter\(\{ limit: 120/);
  assert.match(srcFiles['db.js'], /rejectUnauthorized: true/);
  assert.doesNotMatch(srcFiles['db.js'], /rejectUnauthorized:\s*false/);
  assert.doesNotMatch(srcFiles['admin.js'], /admin:hint/);
  assert.doesNotMatch(src, /ILLICIT_OWNER_IDS|parseOwnerIds|ownerIds/);
  assert.doesNotMatch(srcFiles['admin.js'], /consentSecrets|CONSENT_SECRET/);
});

test('row security that hides every account_roles row denies a non-postgres reader', () => {
  const owner = {
    illicit_id: '11111111-1111-1111-1111-111111111111',
    role: 'owner',
    product: null,
    status: 'active'
  };
  const deleted = { ...owner, illicit_id: '22222222-2222-2222-2222-222222222222', status: 'deleted' };
  function rowsFor(roleName) {
    const bypass = roleName === 'postgres';
    return [owner, deleted].filter(row => bypass || false);
  }
  function consoleRole(roleName, illicitId) {
    const row = rowsFor(roleName).find(item => (
      item.illicit_id === illicitId
      && item.status !== 'deleted'
      && (item.role === 'owner' || item.role === 'admin')
      && item.status === 'active'
      && (item.product == null || item.product === 'mushrum')
    ));
    return row ? row.role : null;
  }
  assert.equal(consoleRole('mushrum_reader', owner.illicit_id), null);
  assert.equal(consoleRole('postgres', owner.illicit_id), 'owner');
  assert.equal(consoleRole('postgres', deleted.illicit_id), null);
  const gate = functionBody('core.mushrum_console_admin');
  assert.match(gate, /COALESCE\(v_role IN \('owner', 'admin'\), false\)/);
  assert.doesNotMatch(gate, /FROM core\.account_roles/);
});

test('remote pools keep verify-full even when the url says sslmode=require', () => {
  const options = databaseConnection(
    'postgresql://u:p@db.example.supabase.co:5432/postgres?sslmode=require&uselibpqcompat=true',
    {}
  );
  assert.equal(options.connectionString.includes('sslmode'), false);
  assert.equal(options.ssl.rejectUnauthorized, true);
  assert.equal(options.ssl.checkServerIdentity, undefined);
  assert.match(new X509Certificate(options.ssl.ca).subject, /Supabase Root 2021 CA/);
  const client = new pg.Client(options);
  assert.equal(client.connectionParameters.ssl.rejectUnauthorized, true);
  assert.match(String(client.connectionParameters.ssl.ca), /BEGIN CERTIFICATE/);
  assert.equal(databaseConnection('postgresql://u:p@127.0.0.1:5432/postgres?sslmode=require', {}).ssl, undefined);
});

test('sharing preference table matches the requested columns and keeps history', () => {
  assert.match(sql, /CREATE TABLE IF NOT EXISTS core\.sharing_prefs \([\s\S]*illicit_id uuid[\s\S]*mushrum_cloud boolean[\s\S]*updated_at timestamptz[\s\S]*source_product text/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS core\.sharing_pref_history/);
  assert.match(sql, /sharing_pref_history is append-only/);
  assert.match(functionBody('core.set_sharing_pref'), /not_linked/);
  assert.match(functionBody('core.appeal_trust_for_product'), /core\.appeal_trust\(/);
  assert.doesNotMatch(functionBody('core.appeal_trust_for_product'), /p_note'/);
});
