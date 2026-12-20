'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { configure, call, log, newIp } = require('./helpers');

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64)]);
const b64 = (b) => b.toString('base64');

test('extract-pricing: kelvollinen PNG toimii, tyyppi päätellään sisällöstä (ei asiakkaan ilmoituksesta)', async () => {
  configure({ anthropic: () => ({ status: 200, body: { content: [{ text: '{"services":[{"name":"Pesu","price":"20","unit":"/auto","description":"x"}]}' }] } }) });
  const r = await call('extract-pricing.js', { body: { image: b64(PNG), mediaType: 'image/jpeg' } });
  assert.strictEqual(r.statusCode, 200);
  assert.strictEqual(log.anthropic[0].messages[0].content[0].source.media_type, 'image/png');
});

test('extract-pricing: väärä sisältö (teksti, joka väittää olevansa jpeg) hylätään 400, ei oletusta jpegiksi', async () => {
  configure();
  const r = await call('extract-pricing.js', { body: { image: b64(Buffer.from('tämä ei ole kuva, vain tekstiä')), mediaType: 'image/jpeg' } });
  assert.strictEqual(r.statusCode, 400);
  assert.strictEqual(log.anthropic.length, 0);
});

test('extract-pricing: ylisuuri kuva (6 Mt) hylätään (413) ennen LLM-kutsua', async () => {
  configure();
  const big = Buffer.concat([JPEG, Buffer.alloc(6 * 1024 * 1024)]);
  const r = await call('extract-pricing.js', { body: { image: b64(big), mediaType: 'image/jpeg' } });
  assert.strictEqual(r.statusCode, 413);
  assert.strictEqual(log.anthropic.length, 0);
});

test('extract-pricing: ei-base64-merkit hylätään', async () => {
  configure();
  const r = await call('extract-pricing.js', { body: { image: 'data:image/png;base64,@@@<script>', mediaType: 'image/png' } });
  assert.strictEqual(r.statusCode, 400);
  assert.strictEqual(log.anthropic.length, 0);
});

test('extract-pricing: mallin vastaus siivotaan (rakenne, pituudet, < ja > pois)', async () => {
  const many = Array.from({ length: 50 }, (_, i) => ({ name: 'P' + i, price: '1', unit: '', description: '' }));
  configure({
    anthropic: () => ({
      status: 200,
      body: { content: [{ text: JSON.stringify({ services: [{ name: '<script>alert(1)</script>Pesu', price: '20', unit: '/auto', description: 'd'.repeat(1000) }, ...many] }) }] },
    }),
  });
  const r = await call('extract-pricing.js', { body: { image: b64(JPEG) } });
  const out = JSON.parse(r.body);
  assert.ok(out.services.length <= 30);
  assert.ok(!/[<>]/.test(out.services[0].name));
  assert.ok(out.services[0].description.length <= 200);
});

test('extract-pricing: Anthropicin virhesisältöä ei välitetä asiakkaalle', async () => {
  configure({ anthropic: () => ({ status: 400, body: { error: { message: 'SECRET-UPSTREAM-DETAIL' } } }) });
  const r = await call('extract-pricing.js', { body: { image: b64(JPEG) } });
  assert.ok(!/SECRET-UPSTREAM/.test(r.body));
});

test('extract-pricing: rate limit IP:tä kohden (EXTRACT_IP_LIMIT=2)', async () => {
  configure({ durable: 'on' });
  process.env.EXTRACT_IP_LIMIT = '2';
  try {
    const ip = newIp();
    const codes = [];
    for (let i = 0; i < 3; i++) codes.push((await call('extract-pricing.js', { body: { image: b64(JPEG) }, ip })).statusCode);
    assert.deepStrictEqual(codes, [200, 200, 429]);
  } finally { delete process.env.EXTRACT_IP_LIMIT; }
});
