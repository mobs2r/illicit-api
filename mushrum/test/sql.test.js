import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const sql = fs.readFileSync(path.join(root, 'sql', 'mushrum-cloud.sql'), 'utf8');
const src = fs.readdirSync(path.join(root, 'src')).map(name => fs.readFileSync(path.join(root, 'src', name), 'utf8')).join('\n');

function functionBody(name) {
  const start = sql.indexOf(`FUNCTION ${name}`);
  assert.notEqual(start, -1, name);
  const end = sql.indexOf('$$;', start);
  assert.notEqual(end, -1, name);
  return sql.slice(start, end);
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
  assert.doesNotMatch(src, /x-forwarded-for|req\.ip|request\.ip/);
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

test('sharing preference table matches the requested columns and keeps history', () => {
  assert.match(sql, /CREATE TABLE IF NOT EXISTS core\.sharing_prefs \([\s\S]*illicit_id uuid[\s\S]*mushrum_cloud boolean[\s\S]*updated_at timestamptz[\s\S]*source_product text/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS core\.sharing_pref_history/);
  assert.match(sql, /sharing_pref_history is append-only/);
  assert.match(functionBody('core.set_sharing_pref'), /not_linked/);
  assert.match(functionBody('core.appeal_trust_for_product'), /core\.appeal_trust\(/);
  assert.doesNotMatch(functionBody('core.appeal_trust_for_product'), /p_note'/);
});
