'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { configure, call, log, newIp } = require('./helpers');

const valid = { contact_name: 'Testi Tekijä', company_name: 'Testi Oy', email: 'testi@example.fi', phone: '040', service_categories: 'Autopesu', type: 'company' };

test('send-email: kelvollinen pyyntö lähettää yhden ilmoituksen kiinteään vastaanottajaan (pyynnön "to" ohitetaan)', async () => {
  configure();
  const r = await call('send-email.js', { body: { ...valid, to: 'uhri@example.com' } });
  assert.strictEqual(r.statusCode, 200);
  assert.strictEqual(log.resend.length, 1);
  assert.deepStrictEqual(log.resend[0].to, ['ilmoitukset@example.fi']);
});

test('send-email: honeypot-kenttä täytetty -> ei lähetystä', async () => {
  configure();
  const r = await call('send-email.js', { body: { ...valid, hp_url: 'http://spam.example' } });
  assert.strictEqual(r.statusCode, 200);
  assert.strictEqual(log.resend.length, 0);
});

test('send-email: pakolliset kentät validoidaan', async () => {
  configure();
  assert.strictEqual((await call('send-email.js', { body: { ...valid, email: 'ei-sähköposti' } })).statusCode, 400);
  assert.strictEqual((await call('send-email.js', { body: { ...valid, contact_name: '' } })).statusCode, 400);
  assert.strictEqual((await call('send-email.js', { rawBody: '[1,2,3]' })).statusCode, 400);
  assert.strictEqual(log.resend.length, 0);
});

test('send-email: ylisuuri pyyntö hylätään (413)', async () => {
  configure();
  const r = await call('send-email.js', { rawBody: JSON.stringify({ ...valid, experience: 'x'.repeat(20000) }) });
  assert.strictEqual(r.statusCode, 413);
  assert.strictEqual(log.resend.length, 0);
});

test('send-email: toistokutsut rajoittuvat (5 / tunti / IP)', async () => {
  configure({ durable: 'off' });
  const ip = newIp();
  const codes = [];
  for (let i = 0; i < 7; i++) codes.push((await call('send-email.js', { body: valid, ip })).statusCode);
  assert.deepStrictEqual(codes, [200, 200, 200, 200, 200, 429, 429]);
  assert.strictEqual(log.resend.length, 5);
});
