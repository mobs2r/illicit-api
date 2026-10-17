'use strict';

// A database with player rows and no matching product marker is someone else's
// world (Omerta, Atlantis, or the other fork). Never claim it.
async function claimProductDatabase(queryable, product) {
  const reg = await queryable.query(`SELECT to_regclass('public.players') AS players, to_regclass('public.product_installation') AS marker`);
  const hasPlayers = Boolean(reg.rows[0]?.players);
  const hasMarker = Boolean(reg.rows[0]?.marker);
  if (!hasPlayers && !hasMarker) return { state: 'unmigrated' };

  if (hasMarker) {
    const existing = await queryable.query(`SELECT product_id FROM product_installation WHERE id = 'world'`);
    const owner = existing.rows[0]?.product_id || '';
    if (owner === product.id) return { state: 'ready' };
    if (owner) {
      throw Object.assign(new Error(`This database is claimed by ${owner}, not ${product.id}. Use a new Supabase project.`), { code: 'FOREIGN_WORLD' });
    }
  }

  if (hasPlayers) {
    const count = await queryable.query('SELECT COUNT(*)::int AS n FROM players');
    if (Number(count.rows[0]?.n || 0) > 0) {
      throw Object.assign(new Error(`Refusing to use a database that already has player accounts and no ${product.id} marker.`), { code: 'FOREIGN_WORLD' });
    }
  }

  await queryable.query(`CREATE TABLE IF NOT EXISTS product_installation (
    id text PRIMARY KEY,
    product_id text NOT NULL,
    claimed_at timestamptz NOT NULL DEFAULT NOW()
  )`);
  try {
    await queryable.query(`INSERT INTO product_installation (id, product_id) VALUES ('world', $1)`, [product.id]);
  } catch (err) {
    if (err.code !== '23505') throw err;
    const existing = await queryable.query(`SELECT product_id FROM product_installation WHERE id = 'world'`);
    if (existing.rows[0]?.product_id !== product.id) {
      throw Object.assign(new Error(`This database is claimed by ${existing.rows[0]?.product_id || 'another product'}, not ${product.id}.`), { code: 'FOREIGN_WORLD' });
    }
  }
  return { state: 'claimed' };
}

module.exports = { claimProductDatabase };
