const test = require('node:test');
const assert = require('node:assert/strict');
const BoardLock = require('./boardlock');

test('encryptSession and decryptSession round-trip a board object', () => {
  const session = { version: 6, videos: [{ id: 'v1', path: 'G:\\secret\\clip.mp4' }] };
  const env = BoardLock.encryptSession(session, 'over-9000');
  assert.equal(BoardLock.isEncrypted(env), true);
  assert.equal(BoardLock.isEncrypted(session), false);
  assert.equal(BoardLock.isEncrypted(null), false);
  assert.ok(!JSON.stringify(env).includes('clip.mp4'));
  assert.deepEqual(BoardLock.decryptSession(env, 'over-9000'), session);
});

test('decryptSession rejects wrong or empty password', () => {
  const env = BoardLock.encryptSession({ version: 6, videos: [] }, 'kakarot');
  assert.throws(() => BoardLock.decryptSession(env, 'vegeta'), /Incorrect password/);
  assert.throws(() => BoardLock.decryptSession(env, ''), /Password required/);
  assert.throws(() => BoardLock.encryptSession({ videos: [] }, ''), /Password cannot be empty/);
});
