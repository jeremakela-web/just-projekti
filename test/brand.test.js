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

// Asiakkaille näkyvät alatunnisteet (© Just. · Kansallisvaranto Oy · Y-tunnus ...) on tarkoituksella
// jätetty ennalleen: juridinen nimi voi olla pakollinen -> Jeren päätös. Merkitty TODO:ksi,
// jotta testi ei kaada sarjaa mutta muistuttaa asiasta.
test('asiakassivujen alatunnisteet eivät sisällä sisäistä yhtiönimeä', { todo: 'Jeren päätös: juridinen nimi alatunnisteessa' }, () => {
  const pages = fs.readdirSync(ROOT).filter((f) => f.endsWith('.html'));
  const offenders = pages.filter((f) => INTERNAL.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
  assert.deepStrictEqual(offenders, []);
});
