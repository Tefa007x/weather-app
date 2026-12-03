const router = require('express').Router();
const bcrypt = require('bcrypt');
const rateLimit = require('express-rate-limit');
const config = require('../config/config');
const { pool } = require('../config/db');
const { AppError, wrap, fromDbError } = require('../middleware/errors');
const { createSession, destroySession } = require('../services/sessions');
const { requireAuth } = require('../middleware/middleware');
const { toUser } = require('../utils/models');
const { normalizeUsername, normalizeEmail, validateUsername, validateEmail, validatePassword } = require('../utils/validators');
const { TtlCache } = require('../services/cache');

const ACCOUNT_FAIL_LIMIT = 100;
const ACCOUNT_FAIL_WINDOW_MS = 60 * 60 * 1000;
const userFailedLogins = new TtlCache(2000);
const missFailedLogins = new TtlCache(2000);

function normalizeLoginKey(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const normalized = trimmed.includes('@')
    ? normalizeEmail(trimmed)
    : normalizeUsername(trimmed);
  return normalized.toLowerCase().slice(0, 254);
}

function storeFor(key) {
  return key.startsWith('u:') ? userFailedLogins : missFailedLogins;
}

function getFailState(key) {
  return storeFor(key).get(key) || { count: 0, expiresAt: Date.now() + ACCOUNT_FAIL_WINDOW_MS };
}

function recordFailedLogin(key) {
  const cur = getFailState(key);
  const ttl = Math.max(1000, cur.expiresAt - Date.now());
  storeFor(key).set(key, { count: cur.count + 1, expiresAt: cur.expiresAt }, ttl);
}

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: config.authRateLimit,
  skipSuccessfulRequests: true, // only failed attempts count
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res, next) => next(new AppError(429, 'too_many_requests', 'Too many attempts. Please wait a few minutes and try again.')),
});

// Sign-ups per IP, counting every attempt (the limiter above only counts failed ones).
const registerLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: config.registerRateLimit,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res, next) => next(new AppError(429, 'too_many_requests', 'Too many sign-ups from this network. Please try again later.')),
});

// All login attempts per IP per minute (prevents flooding bcrypt with valid logins).
const loginBurstLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: config.loginRateLimit,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res, next) => next(new AppError(429, 'too_many_requests', 'Too many sign-in attempts. Please wait a minute and try again.')),
});

// Compared against when the account does not exist, so response time does not reveal valid usernames.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', config.bcryptRounds);

router.post('/register', registerLimiter, wrap(async (req, res) => {
  const body = req.body || {};
  const username = normalizeUsername(body.username);
  const email = normalizeEmail(body.email);
  const problem = validateUsername(username) || validateEmail(email) || validatePassword(body.password);
  if (problem) throw new AppError(400, 'validation_error', problem);

  const passwordHash = await bcrypt.hash(body.password, config.bcryptRounds);
  if (res.locals.timedOut || res.headersSent) return;
  let insertId;
  try {
    [{ insertId }] = await pool.query('INSERT INTO users (username, email, password_hash) VALUES (?, ?, ?)', [username, email, passwordHash]);
  } catch (err) {
    throw fromDbError(err);
  }
  if (res.locals.timedOut || res.headersSent) return;
  await createSession(res, insertId, req);
  if (res.locals.timedOut || res.headersSent) return;
  res.status(201).json({ user: toUser({ id: insertId, username, email, temperature_unit: 'C' }) });
}));

router.post('/login', loginBurstLimiter, limiter, wrap(async (req, res) => {
  const { identifier, password } = req.body || {};
  if (typeof identifier !== 'string' || typeof password !== 'string' || !identifier.trim() || !password) {
    throw new AppError(400, 'validation_error', 'Please fill in all required credentials.');
  }
  const id = identifier.trim();
  const column = id.includes('@') ? 'email' : 'username'; // fixed set, safe to interpolate
  const value = column === 'email' ? id.toLowerCase() : normalizeUsername(id);

  const [rows] = await pool.query(
    `SELECT id, username, email, temperature_unit, password_hash FROM users WHERE ${column} = ? LIMIT 1`,
    [value],
  );
  if (res.locals.timedOut || res.headersSent) return;
  const user = rows[0];
  const acctKey = user ? `u:${user.id}` : `miss:${normalizeLoginKey(identifier)}`;
  if (getFailState(acctKey).count >= ACCOUNT_FAIL_LIMIT) {
    throw new AppError(429, 'too_many_requests', 'Too many failed attempts for this account. Please wait a while and try again.');
  }
  const ok = await bcrypt.compare(password.slice(0, 200), user ? user.password_hash : DUMMY_HASH);
  if (res.locals.timedOut || res.headersSent) return;
  if (!user || !ok) {
    recordFailedLogin(acctKey);
    throw new AppError(401, 'invalid_credentials', 'Invalid username/email or password.');
  }

  storeFor(acctKey).delete(acctKey);
  await createSession(res, user.id, req);
  if (res.locals.timedOut || res.headersSent) return;
  res.json({ user: toUser(user) });
}));

router.post('/logout', wrap(async (req, res) => {
  await destroySession(req, res);
  if (res.locals.timedOut || res.headersSent) return;
  res.status(204).end();
}));

router.get('/me', requireAuth, (req, res) => res.json({ user: req.user }));

module.exports = router;
