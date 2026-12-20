'use strict';
// Sisäistä yhtiönimeä ("Kansallisvaranto") ei saa näyttää asiakkaille chat-promptissa eikä
// korjatuissa asiakasteksteissä. Asiakasviestinnässä käytetään Just.-brändiä.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { configure, call, log } = require('./helpers');

const ROOT = path.join(__dirname, '..');
const FUNCTIONS_DIR = process.env.FUNCTIONS_DIR || path.join(ROOT, 'netlify', 'functions');
const INTERNAL = /kansallisvaranto/i;

test('chat.js: prompti ei sisällä sisäistä yhtiönimeä (staattinen)', () => {
  const src = fs.readFileSync(path.join(FUNCTIONS_DIR, 'chat.js'), 'utf8');
  assert.ok(!INTERNAL.test(src), 'chat.js sisältää "Kansallisvaranto"');
});

test('chat: Anthropicille lähetettävä system-prompti ei sisällä sisäistä yhtiönimeä (ajonaikainen)', async () => {
  configure();
  const r = await call('chat.js', { body: { messages: [{ role: 'user', content: 'Kuka ylläpitää palvelua?' }] } });
  assert.strictEqual(r.statusCode, 200);
  assert.ok(!INTERNAL.test(log.anthropic[0].system), 'system-prompti sisältää "Kansallisvaranto"');
  assert.match(log.anthropic[0].system, /Just\./); // brändi säilyy
});

test('send-email: ilmoitusviesti ei sisällä sisäistä yhtiönimeä (staattinen)', () => {
  const src = fs.readFileSync(path.join(FUNCTIONS_DIR, 'send-email.js'), 'utf8');
  assert.ok(!INTERNAL.test(src));
});

// Alatunnisteessa näytetään juridinen nimi ja OIKEA Y-tunnus (Kansallisvaranto Oy, 3254818-5; päätös 20.12.2026).
// Aiemmin sivuilla oli toisen yhtiön (GB Pro Oy) Y-tunnus 2656481-6.
test('asiakassivujen alatunnisteessa on oikea Y-tunnus eikä väärää', () => {
  const pages = fs.readdirSync(ROOT).filter((f) => f.endsWith('.html'));
  const withFooter = pages.filter((f) => /class="fcopy"[^>]*>[^<]*Y-tunnus/.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
  assert.strictEqual(withFooter.length, 9, 'alatunniste puuttuu joltain sivulta');
  for (const f of pages) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.ok(!src.includes('2656481-6'), f + ': väärä Y-tunnus');
    if (withFooter.includes(f)) assert.ok(src.includes('Y-tunnus: 3254818-5'), f + ': oikea Y-tunnus puuttuu');
  }
});
