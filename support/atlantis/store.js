'use strict';
const { randomUUID } = require('node:crypto');
const { CATALOG, dailyQuote } = require('./economy');
class Store {
  constructor(pool) { this.pool = pool; }
  async ready() {
    const result = await this.pool.query("SELECT product FROM atlantis_installation WHERE singleton = true");
    if (result.rows[0]?.product !== 'atlantis') throw new Error('Atlantis database identity check failed');
    // Qualified on purpose: Atlantis must notice Omerta whether its tables still
    // live in public or have moved to the omerta schema. search_path cannot see both.
    const forbidden = await this.pool.query("SELECT COALESCE(to_regclass('omerta.players'), to_regclass('public.players')) AS legacy");
    if (forbidden.rows[0]?.legacy) throw new Error('Atlantis cannot run against the Omerta database');
    await this.pool.query('SELECT slot FROM atlantis_equipment LIMIT 0');
  }
  async transaction(callback) {
    const client = await this.pool.connect();
    try { await client.query('BEGIN'); const result = await callback(client); await client.query('COMMIT'); return result; }
    catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
  }
  async signIn(provider, subject, displayName) {
    if (!['steam', 'google', 'discord', 'twitch'].includes(provider) || !subject) throw new Error('Unsupported identity');
    return this.transaction(async client => {
      // Serialize first sign-ins for the same identity without merging by email or name.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`${provider}:${subject}`]);
      const existing = await client.query('SELECT account_id FROM atlantis_identities WHERE provider=$1 AND subject=$2', [provider, String(subject)]);
      if (existing.rows.length) return existing.rows[0].account_id;
      const id = randomUUID();
      const name = String(displayName || 'Navigator').normalize('NFC').replace(/[\p{Cc}\p{Cf}<>]/gu, '').slice(0, 80) || 'Navigator';
      await client.query('INSERT INTO atlantis_accounts (id, display_name) VALUES ($1,$2)', [id, name]);
      await client.query('INSERT INTO atlantis_identities (provider, subject, account_id) VALUES ($1,$2,$3)', [provider, String(subject), id]);
      return id;
    });
  }
  async account(id, client = this.pool, lock = false) {
    const result = await client.query(`SELECT id, display_name, coins, last_claim_day::text, streak FROM atlantis_accounts WHERE id=$1${lock ? ' FOR UPDATE' : ''}`, [id]);
    if (!result.rows.length) throw Object.assign(new Error('Sign in again.'), { status: 401 });
    return result.rows[0];
  }
  async snapshot(id) {
    const account = await this.account(id);
    const inventory = await this.pool.query('SELECT item_id FROM atlantis_inventory WHERE account_id=$1 ORDER BY acquired_at', [id]);
    const equipment = await this.pool.query('SELECT slot,item_id FROM atlantis_equipment WHERE account_id=$1', [id]);
    return { ...account, daily: dailyQuote(account.last_claim_day, account.streak), inventory: inventory.rows.map(row => row.item_id), equipment: Object.fromEntries(equipment.rows.map(row => [row.slot,row.item_id])) };
  }
  async equip(id, itemId, enabled = true) {
    const item = CATALOG.find(row => row.id === itemId);
    if (!item || typeof enabled !== 'boolean') throw Object.assign(new Error('Invalid equipment selection.'), { status: 400 });
    return this.transaction(async client => {
      await this.account(id, client, true);
      const owned = await client.query('SELECT 1 FROM atlantis_inventory WHERE account_id=$1 AND item_id=$2', [id,item.id]);
      if (!owned.rows.length) throw Object.assign(new Error('Collect this item before equipping it.'), { status: 403 });
      if (enabled) await client.query('INSERT INTO atlantis_equipment (account_id,slot,item_id) VALUES ($1,$2,$3) ON CONFLICT (account_id,slot) DO UPDATE SET item_id=EXCLUDED.item_id', [id,item.slot,item.id]);
      else await client.query('DELETE FROM atlantis_equipment WHERE account_id=$1 AND slot=$2 AND item_id=$3', [id,item.slot,item.id]);
      return { itemId:item.id, slot:item.slot, enabled };
    });
  }
  async claim(id) {
    return this.transaction(async client => {
      const account = await this.account(id, client, true);
      const { rows } = await client.query('SELECT clock_timestamp() AS now');
      const quote = dailyQuote(account.last_claim_day, account.streak, new Date(rows[0].now));
      if (!quote.available) throw Object.assign(new Error('Today’s coins have already been claimed.'), { status: 409 });
      await client.query('INSERT INTO atlantis_ledger (account_id, kind, reference, amount) VALUES ($1,$2,$3,$4)', [id, 'daily', quote.day, quote.coins]);
      await client.query('UPDATE atlantis_accounts SET coins=coins+$2, last_claim_day=$3, streak=$4 WHERE id=$1', [id, quote.coins, quote.day, quote.streak]);
      return quote;
    });
  }
  async purchase(id, itemId) {
    const item = CATALOG.find(row => row.id === itemId);
    if (!item) throw Object.assign(new Error('Item not found.'), { status: 404 });
    return this.transaction(async client => {
      const account = await this.account(id, client, true);
      const owned = await client.query('SELECT 1 FROM atlantis_inventory WHERE account_id=$1 AND item_id=$2', [id, item.id]);
      if (owned.rows.length) throw Object.assign(new Error('You already own this item.'), { status: 409 });
      if (account.coins < item.price) throw Object.assign(new Error('Not enough coins.'), { status: 409 });
      await client.query('INSERT INTO atlantis_inventory (account_id,item_id) VALUES ($1,$2)', [id, item.id]);
      await client.query('UPDATE atlantis_accounts SET coins=coins-$2 WHERE id=$1', [id, item.price]);
      await client.query('INSERT INTO atlantis_ledger (account_id,kind,reference,amount) VALUES ($1,$2,$3,$4)', [id, 'purchase', item.id, -item.price]);
      return item;
    });
  }
}
module.exports = { Store };
