const test = require('node:test');
const assert = require('node:assert');
const { requireReady, sameOriginGuard, noStore } = require('../src/middleware/middleware');
const { fromDbError } = require('../src/middleware/errors');

const mockReq = ({ method = 'POST', headers = {}, schemaReady = true } = {}) => ({
  method,
  app: { locals: { schemaReady } },
  get: (name) => headers[name.toLowerCase()],
});

test('requireReady returns 503 until schemaReady is true', () => {
  let err;
  requireReady(mockReq({ schemaReady: false }), {}, (e) => { err = e; });
  assert.strictEqual(err.status, 503);

  let passed = false;
  requireReady(mockReq({ schemaReady: true }), {}, (e) => { passed = !e; });
  assert.strictEqual(passed, true);
});

test('sameOriginGuard allows safe methods and matching origins, blocks cross-origin POST', () => {
  let err;
  sameOriginGuard(mockReq({ method: 'GET', headers: { origin: 'http://evil.example', host: 'localhost:8080' } }), {}, (e) => { err = e; });
  assert.strictEqual(err, undefined);

  sameOriginGuard(mockReq({ headers: { origin: 'http://localhost:8080', 'x-forwarded-host': 'localhost:8080, proxy:80' } }), {}, (e) => { err = e; });
  assert.strictEqual(err, undefined);

  sameOriginGuard(mockReq({ headers: { origin: 'http://evil.example', host: 'localhost:8080' } }), {}, (e) => { err = e; });
  assert.strictEqual(err.status, 403);
  assert.strictEqual(err.code, 'forbidden_origin');
});

test('noStore sets Cache-Control: no-store', () => {
  const setHeaders = {};
  noStore({}, { set: (k, v) => { setHeaders[k] = v; } }, () => {});
  assert.strictEqual(setHeaders['Cache-Control'], 'no-store');
});

test('fromDbError maps duplicate key constraints to 409 AppError', () => {
  const emailErr = fromDbError({ code: 'ER_DUP_ENTRY', sqlMessage: "Duplicate entry for key 'uq_users_email'" });
  assert.strictEqual(emailErr.status, 409);
  assert.strictEqual(emailErr.code, 'email_taken');

  const userErr = fromDbError({ code: 'ER_DUP_ENTRY', sqlMessage: "Duplicate entry for key 'uq_users_username'" });
  assert.strictEqual(userErr.status, 409);
  assert.strictEqual(userErr.code, 'username_taken');
});
