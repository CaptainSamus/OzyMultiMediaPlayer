// Password protection for saved .mvp boards using Node's built-in crypto
// (scrypt key derivation + AES-256-GCM authenticated encryption).
const crypto = require('node:crypto');

const FORMAT_KEY = 'ozyEncrypted';
const KEY_LEN = 32;
const SALT_LEN = 16;
const IV_LEN = 12;

function isEncrypted(data) {
  return !!(
    data &&
    typeof data === 'object' &&
    data[FORMAT_KEY] === true &&
    typeof data.salt === 'string' &&
    typeof data.iv === 'string' &&
    typeof data.tag === 'string' &&
    typeof data.ciphertext === 'string'
  );
}

function encryptSession(data, password) {
  const pw = typeof password === 'string' ? password : '';
  if (!pw) throw new Error('Password cannot be empty');
  const salt = crypto.randomBytes(SALT_LEN);
  const iv = crypto.randomBytes(IV_LEN);
  const key = crypto.scryptSync(pw, salt, KEY_LEN);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(data), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    [FORMAT_KEY]: true,
    v: 1,
    kdf: 'scrypt',
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  };
}

function decryptSession(envelope, password) {
  if (!isEncrypted(envelope)) throw new Error('Not an encrypted board');
  const pw = typeof password === 'string' ? password : '';
  if (!pw) throw new Error('Password required');
  const salt = Buffer.from(envelope.salt, 'base64');
  const iv = Buffer.from(envelope.iv, 'base64');
  const tag = Buffer.from(envelope.tag, 'base64');
  const ciphertext = Buffer.from(envelope.ciphertext, 'base64');
  const key = crypto.scryptSync(pw, salt, KEY_LEN);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  let plaintext;
  try {
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    throw new Error('Incorrect password');
  }
  return JSON.parse(plaintext);
}

module.exports = { isEncrypted, encryptSession, decryptSession };
