const crypto = require('crypto');
const { pool } = require('../config/db');
const config = require('../config/config');

const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');

async function insertSession(userId, req, db = pool) {
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + config.cookie.maxAgeMs);
  const userAgent = req && typeof req.get === 'function' ? (req.get('user-agent') || '').slice(0, 255) : '';
  await db.query(
    'INSERT INTO sessions (user_id, token_hash, user_agent, expires_at) VALUES (?, ?, ?, ?)',
    [userId, hashToken(token), userAgent, expiresAt],
  );
  return { token, expiresAt };
}

function setSessionCookie(res, token) {
  if (res.headersSent || res.destroyed || res.locals?.timedOut) return;
  res.cookie(config.cookie.name, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookie.secure,
    maxAge: config.cookie.maxAgeMs,
    path: '/',
  });
}

async function createSession(res, userId, req) {
  const old = req && req.cookies && req.cookies[config.cookie.name];
  if (old) await pool.query('DELETE FROM sessions WHERE token_hash = ?', [hashToken(old)]);
  if (res.locals?.timedOut || res.headersSent) return;
  const { token } = await insertSession(userId, req, pool);
  setSessionCookie(res, token);
}

async function destroySession(req, res) {
  const token = req.cookies && req.cookies[config.cookie.name];
  try {
    if (token) await pool.query('DELETE FROM sessions WHERE token_hash = ?', [hashToken(token)]);
  } catch (err) {
    console.error(JSON.stringify({ level: 'error', msg: 'could not delete session', code: err.code || err.message }));
  } finally {
    if (!res.headersSent && !res.destroyed) {
      res.clearCookie(config.cookie.name, {
        httpOnly: true,
        sameSite: 'lax',
        secure: config.cookie.secure,
        path: '/',
      });
    }
  }
}

const purgeExpiredSessions = () => pool.query('DELETE FROM sessions WHERE expires_at <= UTC_TIMESTAMP()');

module.exports = { hashToken, insertSession, setSessionCookie, createSession, destroySession, purgeExpiredSessions };
