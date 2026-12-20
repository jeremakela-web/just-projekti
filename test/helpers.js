'use strict';
// Testiapurit just-projektin funktioille. Ei verkkoa, ei oikeita avaimia.
// Aja: node --test test/*.test.js   (vanhaa koodia vasten: FUNCTIONS_DIR=/polku/functions)
const path = require('path');

process.env.ADMIN_PASSWORD = 'test-admin-password-not-real';
process.env.SUPABASE_SERVICE_KEY = 'test-service-key-not-real';
process.env.ANTHROPIC_API_KEY = 'test-anthropic-key-not-real';
process.env.RESEND_API_KEY = 'test-resend-key-not-real';
process.env.RESEND_FROM_EMAIL = 'Just <noreply@example.fi>';
process.env.NOTIFY_EMAIL = 'ilmoitukset@example.fi';

const FUNCTIONS_DIR = process.env.FUNCTIONS_DIR || path.join(__dirname, '..', 'netlify', 'functions');

const log = { anthropic: [], resend: [], rpc: [] };
let durableMode = 'off'; // 'off' -> RPC 404 (migraatiota ei ajettu), 'on' -> tilallinen laskuri
let anthropicReply = () => ({ status: 200, body: { content: [{ text: 'Hei!' }] } });
const counters = new Map();

function configure(opts = {}) {
  // Nollaa muistilaskurit testien välillä (vanhassa koodissa moduulia ei ole)
  try { require(path.join(FUNCTIONS_DIR, '..', 'lib', 'ratelimit'))._memReset(); } catch (e) { /* ei rate limit -moduulia */ }
  durableMode = opts.durable || 'off';
  anthropicReply = opts.anthropic || (() => ({ status: 200, body: { content: [{ text: 'Hei!' }] } }));
  log.anthropic.length = 0; log.resend.length = 0; log.rpc.length = 0; counters.clear();
  global.fetch = async (url, opts2 = {}) => {
    const u = String(url);
    const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
    if (u.includes('/rest/v1/rpc/rate_limit_check')) {
      const b = JSON.parse(opts2.body);
      log.rpc.push(b);
      if (durableMode !== 'on') return reply(404, { message: 'not found' });
      const k = b.p_key;
      let c = counters.get(k) || 0;
      if (b.p_increment) { c += 1; counters.set(k, c); return reply(200, { allowed: c <= b.p_limit, count: c }); }
      return reply(200, { allowed: c < b.p_limit, count: c });
    }
    if (u.startsWith('https://api.anthropic.com/')) {
      const body = JSON.parse(opts2.body);
      log.anthropic.push(body);
      const r = anthropicReply(body);
      return reply(r.status, r.body);
    }
    if (u.startsWith('https://api.resend.com/')) {
      log.resend.push(JSON.parse(opts2.body));
      return reply(200, { id: 'mock' });
    }
    return reply(404, {});
  };
}

let ipCounter = 0;
const newIp = () => `10.1.${Math.floor(++ipCounter / 250)}.${ipCounter % 250}`;

function call(name, { method = 'POST', body, rawBody, ip } = {}) {
  const fn = require(path.join(FUNCTIONS_DIR, name));
  return fn.handler({
    httpMethod: method,
    headers: { 'x-nf-client-connection-ip': ip || newIp() },
    body: rawBody !== undefined ? rawBody : body === undefined ? undefined : JSON.stringify(body),
  });
}

module.exports = { configure, call, log, newIp, FUNCTIONS_DIR };
