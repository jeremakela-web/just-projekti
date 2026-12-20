'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { configure, call, newIp, FUNCTIONS_DIR } = require('./helpers');

const GOOD = process.env.ADMIN_PASSWORD;
const adminCall = (adminPassword, ip, action = 'ping') => call('admin-api.js', { body: { action, adminPassword }, ip });

test('admin-api: oikea salasana (ping) toimii, väärä antaa 401', async () => {
  configure();
  assert.strictEqual((await adminCall(GOOD, newIp())).statusCode, 200);
  assert.strictEqual((await adminCall('väärä', newIp())).statusCode, 401);
});

test('admin-api: toistuvat väärät salasanat lukitsevat IP:n (myös oikea salasana tämän jälkeen 429)', async () => {
  configure({ durable: 'off' });
  const ip = newIp();
  const codes = [];
  for (let i = 0; i < 5; i++) codes.push((await adminCall('väärä-' + i, ip)).statusCode);
  assert.deepStrictEqual(codes, [401, 401, 401, 401, 401]);
  assert.strictEqual((await adminCall(GOOD, ip)).statusCode, 429);
  // toinen IP ei ole lukittu
  assert.strictEqual((await adminCall(GOOD, newIp())).statusCode, 200);
});

test('admin-api: lukitus toimii myös kestävällä laskurilla', async () => {
  configure({ durable: 'on' });
  const ip = newIp();
  for (let i = 0; i < 5; i++) await adminCall('x' + i, ip);
  assert.strictEqual((await adminCall(GOOD, ip)).statusCode, 429);
});

test('admin-api: salasanavertailu käyttää crypto.timingSafeEqual-funktiota', async () => {
  configure();
  const orig = crypto.timingSafeEqual;
  let calls = 0;
  crypto.timingSafeEqual = (...a) => { calls++; return orig(...a); };
  try { await adminCall(GOOD, newIp()); await adminCall('eri-pituinen-salasana-xyz', newIp()); }
  finally { crypto.timingSafeEqual = orig; }
  assert.ok(calls >= 2, 'timingSafeEqual-kutsuja ' + calls);
});

test('check-password-funktio on poistettu (ei erillistä arvauspintaa)', () => {
  assert.ok(!fs.existsSync(path.join(FUNCTIONS_DIR, 'check-password.js')));
});
