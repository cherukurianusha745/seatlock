const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');

class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

// DATABASE_URL = mysql://user:password@host:3306/dbname
function config() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
  const u = new URL(process.env.DATABASE_URL);
  return {
    host: u.hostname,
    port: Number(u.port || 3306),
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: u.pathname.slice(1),
    ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    // MySQL 8 default auth (caching_sha2_password) over a non-TLS LOCAL connection needs this opt-in.
    // Leave it off on hosted databases (they use TLS: set DB_SSL=true instead).
    allowPublicKeyRetrieval: process.env.DB_ALLOW_PUBLIC_KEY === 'true',
    timezone: 'Z', // JS Dates <-> DATETIME columns are UTC
  };
}

let _pool;
function getPool() {
  if (!_pool) {
    _pool = mysql.createPool({ ...config(), waitForConnections: true, connectionLimit: Number(process.env.DB_POOL_MAX || 20) });
    _pool.pool.on('connection', (c) => c.query("SET time_zone = '+00:00'"));
  }
  return _pool;
}

// Normalise mysql2's [rows|header, fields] into one shape.
function norm([r]) {
  return Array.isArray(r)
    ? { rows: r, rowCount: r.length }
    : { rows: [], rowCount: r.affectedRows, affectedRows: r.affectedRows, insertId: r.insertId };
}
const pool = {
  query: async (sql, params) => norm(await getPool().query(sql, params)),
  end: async () => { if (_pool) await _pool.end(); },
};

// Run fn in one transaction. READ COMMITTED so every read sees the latest committed
// data once we hold a lock (MySQL's default REPEATABLE READ would read an older snapshot).
// Deadlocks are retried: they are normal in InnoDB under heavy contention.
async function tx(fn) {
  for (let attempt = 0; ; attempt++) {
    const conn = await getPool().getConnection();
    try {
      await conn.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
      await conn.beginTransaction();
      const result = await fn({ query: async (sql, params) => norm(await conn.query(sql, params)) });
      await conn.commit();
      return result;
    } catch (err) {
      try { await conn.rollback(); } catch (_) { /* connection already dead */ }
      if (err.errno === 1213 && attempt < 4) continue; // ER_LOCK_DEADLOCK
      throw err;
    } finally {
      conn.release();
    }
  }
}

async function migrate() {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
  const conn = await mysql.createConnection({ ...config(), multipleStatements: true });
  try {
    await conn.query("SET time_zone = '+00:00'");
    await conn.query("SELECT GET_LOCK('seatlock_migrate', 30)"); // two instances booting together
    await conn.query(sql);
    // Upgrade databases created by an earlier version (CREATE TABLE IF NOT EXISTS won't add columns).
    const wanted = {
      description: 'TEXT NULL',
      venue: 'VARCHAR(200) NULL',
      city: 'VARCHAR(100) NULL',
      category: "VARCHAR(40) NOT NULL DEFAULT 'Concert'",
      starts_at: 'DATETIME(3) NULL',
      price_minor: 'INT NOT NULL DEFAULT 0',
    };
    const [have] = await conn.query(
      "SELECT COLUMN_NAME AS c FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'events'");
    const names = new Set(have.map((r) => r.c));
    for (const [col, def] of Object.entries(wanted))
      if (!names.has(col)) await conn.query(`ALTER TABLE events ADD COLUMN ${col} ${def}`);
    await conn.query("SELECT RELEASE_LOCK('seatlock_migrate')");
  } finally {
    await conn.end();
  }
}

module.exports = { pool, tx, migrate, HttpError };
