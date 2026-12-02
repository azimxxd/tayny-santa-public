const { SqliteStore } = require('./sqlite-store');
const { PgStore } = require('./pg-store');
const { ConflictError } = require('./helpers');

/**
 * Create and initialize the storage adapter (PostgreSQL if DATABASE_URL is set, otherwise SQLite).
 * @param {{ databaseUrl?: string, sqlitePath?: string }} options
 */
async function createStore(options = {}) {
  const databaseUrl = (options.databaseUrl || '').trim();
  const store = databaseUrl
    ? new PgStore(databaseUrl)
    : new SqliteStore(options.sqlitePath || './data/santa.db');

  await store.init();
  return store;
}

module.exports = { createStore, ConflictError };
