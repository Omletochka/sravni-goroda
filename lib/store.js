'use strict';
const fs = require('node:fs');
const path = require('node:path');
const lockfile = require('proper-lockfile');

async function openStore(options = {}) {
  if (options.databaseUrl) {
    const { Client } = require('pg');
    // TLS verification remains enabled. Use sslmode=verify-full or the provider's CA.
    const client = new Client({ connectionString: options.databaseUrl, connectionTimeoutMillis: 10000 });
    client.on('error', e => { console.error('PostgreSQL connection lost:', e.message); setTimeout(() => process.kill(process.pid, 'SIGTERM'), 25).unref(); });
    await client.connect();
    const lock = await client.query('SELECT pg_try_advisory_lock(1936879209, 2) AS locked');
    if (!lock.rows[0].locked) { await client.end(); const error = new Error('Another game server owns this database. Run ONE instance.'); error.code = 'SG_STORE_BUSY'; throw error; }
    await client.query('CREATE TABLE IF NOT EXISTS city_game_state (id INTEGER PRIMARY KEY CHECK(id=1), payload JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())');
    return {
      kind: 'postgres',
      async load() { const r = await client.query('SELECT payload FROM city_game_state WHERE id=1'); return r.rows[0]?.payload || null; },
      async save(state) { await client.query('INSERT INTO city_game_state(id,payload) VALUES(1,$1) ON CONFLICT(id) DO UPDATE SET payload=EXCLUDED.payload, updated_at=NOW()', [JSON.stringify(state)]); },
      async close() { await client.end(); }
    };
  }
  const dir = path.resolve(options.dataDir || 'data');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const release = await lockfile.lock(dir, { stale: 15000, update: 5000, retries: 0, onCompromised: err => { console.error('Database lock lost:', err.message); process.exit(1); } });
  const Database = require('better-sqlite3');
  let sql;
  try {
    sql = new Database(path.join(dir, 'game.sqlite'));
    fs.chmodSync(path.join(dir, 'game.sqlite'), 0o600);
    sql.pragma('journal_mode = WAL'); sql.pragma('synchronous = FULL'); sql.pragma('busy_timeout = 5000');
    sql.exec('CREATE TABLE IF NOT EXISTS game_state (id INTEGER PRIMARY KEY CHECK(id=1), payload TEXT NOT NULL)');
  } catch (e) { await release(); throw e; }
  const read = sql.prepare('SELECT payload FROM game_state WHERE id=1');
  const write = sql.prepare('INSERT INTO game_state(id,payload) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload');
  return {
    kind: 'sqlite', dir,
    async load() { const r = read.get(); return r ? JSON.parse(r.payload) : null; },
    async save(state) { write.run(JSON.stringify(state)); },
    async close() { sql.close(); await release(); }
  };
}
module.exports = { openStore };
