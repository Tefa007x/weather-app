const test = require('node:test');
const assert = require('node:assert');
const { hashToken } = require('../src/services/sessions');

test('hashToken returns deterministic 64-char SHA-256 hex digest', () => {
  const h1 = hashToken('sample-session-token');
  const h2 = hashToken('sample-session-token');
  const h3 = hashToken('different-token');
  assert.strictEqual(h1, h2);
  assert.notStrictEqual(h1, h3);
  assert.match(h1, /^[a-f0-9]{64}$/);
});
