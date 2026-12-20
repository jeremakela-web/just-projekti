'use strict';
// Rate limit Netlify-funktioille ilman uutta maksullista palvelua.
//
// Kaksi kerrosta:
//  1) Muistinsisäinen laskuri (per funktiokontti) – nopea, mutta tilaton ympäristö nollaa sen
//     kontin vaihtuessa, joten se EI yksin riitä.
//  2) Kestävä laskuri Supabasessa (RPC rate_limit_check, ks. supabase/PROPOSED_migration_rate_limits.sql).
//     Jos migraatiota ei ole ajettu tai Supabase ei vastaa, käytetään pelkkää muistilaskuria
//     (ja logataan varoitus kerran).
//
// IP:tä ei tallenneta selkokielisenä: avaimessa on SHA-256-tiiviste (suola: RATE_LIMIT_SALT, valinnainen).
// Ei salaisia arvoja tässä tiedostossa.

const crypto = require('crypto');

const SUPA_URL = 'https://mebuynheutnegvvofnrl.supabase.co';
const mem = new Map();
let warnedDurable = false;

function clientIp(event) {
  const h = (event && event.headers) || {};
  const get = (n) => {
    for (const k of Object.keys(h)) if (k.toLowerCase() === n) return h[k];
    return undefined;
  };
  const nf = get('x-nf-client-connection-ip');
  if (nf) return String(nf).trim();
  const xff = get('x-forwarded-for');
  if (xff) return String(xff).split(',')[0].trim();
  return 'unknown';
}

function ipKey(event, bucket) {
  const salt = process.env.RATE_LIMIT_SALT || 'just-rl';
  const hash = crypto.createHash('sha256').update(salt + '|' + clientIp(event)).digest('hex').slice(0, 24);
  return `${bucket}:${hash}`;
}

function memCheck(key, limit, windowSec, increment) {
  const now = Date.now();
  if (mem.size > 5000) {
    for (const [k, v] of mem) if (v.resetAt <= now) mem.delete(k);
    if (mem.size > 5000) mem.clear();
  }
  let e = mem.get(key);
  if (!e || e.resetAt <= now) {
    e = { count: 0, resetAt: now + windowSec * 1000 };
    if (increment) mem.set(key, e);
  }
  if (increment) {
    e.count += 1;
    mem.set(key, e);
    return { allowed: e.count <= limit, count: e.count, source: 'memory', retryAfter: Math.ceil((e.resetAt - now) / 1000) };
  }
  return { allowed: e.count < limit, count: e.count, source: 'memory', retryAfter: Math.ceil((e.resetAt - now) / 1000) };
}

async function durableCheck(key, limit, windowSec, increment) {
  const svc = process.env.SUPABASE_SERVICE_KEY;
  if (!svc) return null;
  try {
    const res = await fetch(`${SUPA_URL}/rest/v1/rpc/rate_limit_check`, {
      method: 'POST',
      headers: { apikey: svc, Authorization: 'Bearer ' + svc, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_key: key, p_limit: limit, p_window_seconds: windowSec, p_increment: increment }),
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) throw new Error('rpc status ' + res.status);
    const j = await res.json();
    if (!j || typeof j.allowed !== 'boolean') throw new Error('rpc bad shape');
    return { allowed: j.allowed, count: j.count, source: 'supabase', retryAfter: windowSec };
  } catch (e) {
    if (!warnedDurable) {
      warnedDurable = true;
      console.warn('ratelimit: kestävä laskuri ei käytettävissä, käytetään muistilaskuria (' + (e && e.message) + ')');
    }
    return null;
  }
}

// bucket: esim. 'chat'; per IP. increment=false -> vain luku (lukituksen tarkistus).
async function rateLimit(event, bucket, { limit, windowSec, increment = true } = {}) {
  return check(ipKey(event, bucket), limit, windowSec, increment);
}

// Globaali (ei IP-kohtainen) laskuri, esim. päiväkatto LLM-kuluille.
async function globalLimit(bucket, { limit, windowSec, increment = true } = {}) {
  const day = new Date().toISOString().slice(0, 10);
  return check(`${bucket}:${day}`, limit, windowSec, increment);
}

async function check(key, limit, windowSec, increment) {
  const m = memCheck(key, limit, windowSec, increment);
  if (!m.allowed) return m;
  const d = await durableCheck(key, limit, windowSec, increment);
  return d || m;
}

function tooMany(result, extra = {}) {
  return {
    statusCode: 429,
    headers: { 'Content-Type': 'application/json', 'Retry-After': String((result && result.retryAfter) || 60) },
    body: JSON.stringify({ error: 'rate_limited', ...extra }),
  };
}

function envInt(name, dflt) {
  const v = parseInt(process.env[name], 10);
  return Number.isFinite(v) && v > 0 ? v : dflt;
}

module.exports = { rateLimit, globalLimit, tooMany, clientIp, envInt, _memReset: () => mem.clear() };
