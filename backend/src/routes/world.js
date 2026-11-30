const router = require('express').Router();
const { wrap } = require('../middleware/errors');
const { getWorld } = require('../services/openMeteo');

// World Weather page: one cached, batched Open-Meteo request for every station.
router.get('/world', wrap(async (req, res) => {
  const forceRefresh = req.query.refresh === 'true';
  res.json(await getWorld({ forceRefresh }));
}));

module.exports = router;
