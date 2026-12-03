const router = require('express').Router();
const { pool } = require('../config/db');
const { AppError, wrap } = require('../middleware/errors');
const { searchPlaces, getCachedPlace, getPlaceById } = require('../services/openMeteo');

const MAX_FAVORITES = 50;
const COLUMNS = 'place_id AS id, name, admin1, country, latitude, longitude';
const toPlaceId = (v) => {
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n <= 0) throw new AppError(400, 'validation_error', 'Invalid place id.');
  return n;
};

// Live city autocomplete search
router.get('/places/search', wrap(async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim().replace(/\s+/g, ' ') : '';
  if (q.length < 2 || q.length > 100) {
    throw new AppError(400, 'validation_error', 'Enter 2 to 100 characters to search cities.');
  }
  const results = await searchPlaces(q, req.query.limit);
  res.json({ results });
}));

// "My Places" panel: favorites + the 5 most recent searches.
router.get('/places', wrap(async (req, res) => {
  const uid = req.user.id;
  const [[favorites], [recent]] = await Promise.all([
    pool.query(`SELECT ${COLUMNS} FROM favorites WHERE user_id = ? ORDER BY created_at DESC, id DESC`, [uid]),
    pool.query(`SELECT ${COLUMNS} FROM search_history WHERE user_id = ? ORDER BY searched_at DESC, id DESC LIMIT 5`, [uid]),
  ]);
  res.json({ favorites, recent });
}));

// Only a place verified by the server (in search_history or verified place cache) can be saved.
router.post('/favorites', wrap(async (req, res) => {
  const uid = req.user.id;
  const placeId = toPlaceId(req.body && (req.body.placeId ?? req.body.id));

  const [already] = await pool.query(
    'SELECT 1 FROM favorites WHERE user_id = ? AND place_id = ? LIMIT 1',
    [uid, placeId],
  );
  if (res.locals.timedOut || res.headersSent) return;
  if (already.length) return res.status(201).json({ placeId });

  const [[saved]] = await pool.query(
    `SELECT place_id AS id, name, admin1, country, latitude, longitude
       FROM search_history WHERE user_id = ? AND place_id = ?`,
    [uid, placeId],
  );
  if (res.locals.timedOut || res.headersSent) return;
  const place = saved || getCachedPlace(placeId) || await getPlaceById(placeId);
  if (!place) throw new AppError(404, 'place_not_found', 'Search for the city first, then save it.');
  if (res.locals.timedOut || res.headersSent) return;

  const conn = await pool.getConnection();
  try {
    if (res.locals.timedOut || res.headersSent) return;
    await conn.beginTransaction();
    await conn.query('SELECT id FROM users WHERE id = ? FOR UPDATE', [uid]);

    if (res.locals.timedOut || res.headersSent) {
      await conn.rollback();
      return;
    }

    const [exists] = await conn.query(
      'SELECT 1 FROM favorites WHERE user_id = ? AND place_id = ? LIMIT 1',
      [uid, placeId],
    );
    if (!exists.length) {
      const [[{ total }]] = await conn.query(
        'SELECT COUNT(*) AS total FROM favorites WHERE user_id = ?',
        [uid],
      );
      if (res.locals.timedOut || res.headersSent) {
        await conn.rollback();
        return;
      }
      if (total >= MAX_FAVORITES) {
        throw new AppError(400, 'favorites_limit_reached', `You can save up to ${MAX_FAVORITES} favorite cities.`);
      }

      await conn.query(
        'INSERT INTO favorites (user_id, place_id, name, admin1, country, latitude, longitude) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [
          uid,
          place.id,
          [...String(place.name || '')].slice(0, 120).join(''),
          [...String(place.admin1 || '')].slice(0, 120).join(''),
          [...String(place.country || '')].slice(0, 120).join(''),
          place.latitude,
          place.longitude,
        ],
      );
    }

    if (res.locals.timedOut || res.headersSent) {
      await conn.rollback();
      return;
    }
    await conn.commit();
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }

  if (!res.headersSent) res.status(201).json({ placeId });
}));

router.delete('/favorites/:placeId', wrap(async (req, res) => {
  await pool.query('DELETE FROM favorites WHERE user_id = ? AND place_id = ?', [req.user.id, toPlaceId(req.params.placeId)]);
  res.status(204).end();
}));

module.exports = router;
