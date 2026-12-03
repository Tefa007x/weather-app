const mysql = require('mysql2/promise');
const config = require('./config');

const ACQUIRE_TIMEOUT_MS = 5000;
const QUERY_TIMEOUT_MS = 5000;
const rawPool = mysql.createPool({
  ...config.db,
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 50,
  connectTimeout: 5000,
  enableKeepAlive: true,
  keepAliveInitialDelay: 10000,
  charset: 'utf8mb4',
  timezone: 'Z',
});

// Apply session limits to every newly opened pooled connection before its first borrower query.
rawPool.on('connection', (conn) => {
  conn.query(
    { sql: 'SET SESSION max_execution_time = 5000, innodb_lock_wait_timeout = 5', timeout: QUERY_TIMEOUT_MS },
    (err) => {
      if (err) conn.destroy();
    },
  );
});

function wrapConnection(conn) {
  let destroyed = false;
  let released = false;

  async function runQuery(sql, params) {
    const opts = typeof sql === 'string'
      ? { sql, timeout: QUERY_TIMEOUT_MS }
      : { ...sql, timeout: sql.timeout ?? QUERY_TIMEOUT_MS };
    try {
      return await conn.query(opts, params);
    } catch (err) {
      if (err && err.code === 'PROTOCOL_SEQUENCE_TIMEOUT') {
        destroyed = true;
        conn.destroy();
      }
      throw err;
    }
  }

  return {
    query: runQuery,
    beginTransaction: () => runQuery('START TRANSACTION'),
    commit: () => runQuery('COMMIT'),
    rollback: () => (destroyed ? Promise.resolve() : runQuery('ROLLBACK')),
    release: () => {
      if (released) return;
      released = true;
      if (!destroyed) conn.release();
    },
  };
}

function getConnection(acquireTimeoutMs = ACQUIRE_TIMEOUT_MS) {
  let settled = false;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      settled = true;
      const err = new Error('Timed out waiting for a database connection.');
      err.code = 'POOL_ACQUIRE_TIMEOUT';
      reject(err);
    }, acquireTimeoutMs);

    rawPool.getConnection().then((conn) => {
      clearTimeout(timer);
      if (settled) {
        conn.release();
        return;
      }
      settled = true;
      resolve(wrapConnection(conn));
    }, (err) => {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

async function query(sql, params) {
  const conn = await getConnection();
  try {
    return await conn.query(sql, params);
  } finally {
    conn.release();
  }
}

const pool = {
  query,
  getConnection,
  end: () => rawPool.end(),
};

module.exports = { pool, QUERY_TIMEOUT_MS };
