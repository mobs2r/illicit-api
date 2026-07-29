'use strict';

const { Client } = require('pg');

const connectionString = process.env.DATABASE_URL
  || process.env.SUPABASE_DB_URL
  || process.env.POSTGRES_URL;

if (!connectionString) {
  console.error('PostgreSQL parameter check not run: set DATABASE_URL, SUPABASE_DB_URL, or POSTGRES_URL.');
  process.exitCode = 2;
} else {
  run().catch(error => {
    console.error('PostgreSQL parameter check failed:', error.message);
    process.exitCode = 1;
  });
}

async function run() {
  const client = new Client({
    connectionString,
    ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false },
    connectionTimeoutMillis: 10000
  });
  const checks = [];
  let connected = false;

  try {
    await client.connect();
    connected = true;
    await client.query('BEGIN');
    await client.query(`
      CREATE TEMP TABLE parameter_reuse_inventory (
        id bigserial PRIMARY KEY,
        steam_id text NOT NULL,
        item_id text NOT NULL,
        status text NOT NULL DEFAULT 'active',
        quantity integer NOT NULL DEFAULT 1,
        source text,
        wear_float numeric NOT NULL DEFAULT 0,
        acquisition_float numeric NOT NULL DEFAULT 0,
        wear_class text NOT NULL DEFAULT 'wear',
        item_quality text NOT NULL DEFAULT 'standard',
        mastery_xp bigint NOT NULL DEFAULT 0,
        mastery_level integer NOT NULL DEFAULT 1,
        use_count integer NOT NULL DEFAULT 0,
        last_used_at timestamptz,
        broken_at timestamptz,
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await client.query(`
      CREATE TEMP TABLE parameter_reuse_clicker (
        steam_id text PRIMARY KEY,
        clicks bigint NOT NULL DEFAULT 0,
        pending numeric NOT NULL DEFAULT 0,
        total_earned numeric NOT NULL DEFAULT 0,
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    await check('inventory grant floats', async () => {
      await client.query(
        `INSERT INTO parameter_reuse_inventory
         (steam_id, item_id, source, wear_float, acquisition_float, wear_class, broken_at)
         VALUES ($1, $2, $3, $4::numeric, $5::numeric, $6,
                 CASE WHEN $6 = 'wear' AND $4::numeric >= 1 THEN now() ELSE NULL END)`,
        ['parameter-check', 'webfishing:bait:quality_worms', 'parameter_check', 1, 1, 'wear']
      );
    });

    await check('inventory mastery gain', async () => {
      await client.query(
        `WITH targets AS (
           SELECT DISTINCT ON (item_id) id
           FROM parameter_reuse_inventory
           WHERE steam_id = $1 AND item_id = ANY($2::text[]) AND status = 'active' AND quantity > 0
           ORDER BY item_id, updated_at ASC
         )
         UPDATE parameter_reuse_inventory ui
         SET mastery_xp = ui.mastery_xp + $3::bigint,
             mastery_level = LEAST(100, 1 + FLOOR(SQRT((ui.mastery_xp + $3::bigint) / 10.0)))::integer,
             use_count = ui.use_count + 1,
             last_used_at = now(),
             updated_at = now()
         FROM targets
         WHERE ui.id = targets.id`,
        ['parameter-check', ['webfishing:bait:quality_worms'], 4]
      );
    });

    await check('inventory wear gain', async () => {
      await client.query(
        `WITH targets AS (
           SELECT DISTINCT ON (item_id) id
           FROM parameter_reuse_inventory
           WHERE steam_id = $1 AND item_id = ANY($2::text[]) AND status = 'active'
             AND quantity > 0 AND wear_class = 'wear' AND item_quality IN ('standard', 'haunted_standard')
           ORDER BY item_id, updated_at ASC
         )
         UPDATE parameter_reuse_inventory ui
         SET wear_float = LEAST(1, ui.wear_float + CASE
               WHEN ui.item_quality = 'haunted_standard' THEN $3::numeric / 2
               ELSE $3::numeric
             END),
             broken_at = CASE
               WHEN LEAST(1, ui.wear_float + CASE
                 WHEN ui.item_quality = 'haunted_standard' THEN $3::numeric / 2
                 ELSE $3::numeric
               END) >= 1 THEN COALESCE(ui.broken_at, now())
               ELSE NULL
             END,
             updated_at = now()
         FROM targets
         WHERE ui.id = targets.id`,
        ['parameter-check', ['webfishing:bait:quality_worms'], 0.05]
      );
    });

    await client.query(
      `INSERT INTO parameter_reuse_clicker (steam_id)
       VALUES ($1)`,
      ['parameter-check']
    );
    await check('clicker earnings credit', async () => {
      await client.query(
        `UPDATE parameter_reuse_clicker
         SET pending = pending + $2::numeric,
             total_earned = total_earned + $2::numeric,
             updated_at = now()
         WHERE steam_id = $1`,
        ['parameter-check', 12.345]
      );
    });

    console.log(`PostgreSQL parameter check ok: ${checks.join(', ')}.`);
  } finally {
    if (connected) {
      await client.query('ROLLBACK').catch(() => {});
    }
    await client.end().catch(() => {});
  }

  async function check(name, operation) {
    await operation();
    checks.push(name);
  }
}
