const crypto = require('crypto');
const { rateLimit, tooMany } = require('../lib/ratelimit');

const SUPA_URL = 'https://mebuynheutnegvvofnrl.supabase.co';

async function supaFetch(path, options = {}) {
  const key = process.env.SUPABASE_SERVICE_KEY;
  return fetch(`${SUPA_URL}${path}`, {
    ...options,
    headers: {
      apikey: key,
      Authorization: 'Bearer ' + key,
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
}

// Vakioaikainen salasanavertailu: verrataan SHA-256-tiivisteitä (sama pituus aina).
function passwordMatches(given, expected) {
  if (typeof given !== 'string' || typeof expected !== 'string' || !expected) return false;
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

// Epäonnistuneiden yritysten lukitus: 5 väärää / 15 min / IP.
const LOGIN_FAIL_LIMIT = 5;
const LOGIN_WINDOW_SEC = 900;

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, body: 'Method Not Allowed' };
  }

  let body;
  try {
    body = JSON.parse(event.body);
  } catch {
    return { statusCode: 400, body: 'Invalid JSON' };
  }

  const { action, adminPassword, ...params } = body || {};

  // Lukitus ensin: liian monen väärän yrityksen jälkeen ei edes tarkisteta salasanaa.
  const lock = await rateLimit(event, 'adminfail', { limit: LOGIN_FAIL_LIMIT, windowSec: LOGIN_WINDOW_SEC, increment: false });
  if (!lock.allowed) {
    await new Promise(r => setTimeout(r, 500));
    return tooMany(lock);
  }

  if (!passwordMatches(adminPassword, process.env.ADMIN_PASSWORD)) {
    await rateLimit(event, 'adminfail', { limit: LOGIN_FAIL_LIMIT, windowSec: LOGIN_WINDOW_SEC, increment: true });
    await new Promise(r => setTimeout(r, 500));
    return { statusCode: 401, body: 'Unauthorized' };
  }

  // Kirjautumisen tarkistus ilman tietokantakutsua (korvaa erillisen check-password-funktion).
  if (action === 'ping') {
    return { statusCode: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ok: true }) };
  }

  try {
    if (action === 'getPartners') {
      const res = await supaFetch('/rest/v1/partners?select=*&order=created_at.desc');
      const data = await res.json();
      return {
        statusCode: 200,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      };
    }

    if (action === 'toggleActive') {
      const { id, active } = params;
      await supaFetch(`/rest/v1/partners?id=eq.${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ active }),
      });
      return { statusCode: 200, body: '{}' };
    }

    if (action === 'deletePartner') {
      const { id } = params;
      await supaFetch(`/rest/v1/partners?id=eq.${id}`, { method: 'DELETE' });
      return { statusCode: 200, body: '{}' };
    }

    if (action === 'getCustomers') {
      const [usersRes, profilesRes, bookingsRes] = await Promise.all([
        supaFetch('/auth/v1/admin/users?per_page=1000&page=1'),
        supaFetch('/rest/v1/profiles?select=*'),
        supaFetch('/rest/v1/bookings?select=user_id'),
      ]);
      const usersJson = await usersRes.json();
      const profiles = await profilesRes.json();
      const bookings = await bookingsRes.json();

      const users = usersJson.users || [];
      const profileMap = {};
      (Array.isArray(profiles) ? profiles : []).forEach(p => { profileMap[p.id] = p; });
      const bkCounts = {};
      (Array.isArray(bookings) ? bookings : []).forEach(b => {
        bkCounts[b.user_id] = (bkCounts[b.user_id] || 0) + 1;
      });

      const customers = users.map(u => ({
        id: u.id,
        email: u.email,
        created_at: u.created_at,
        full_name: profileMap[u.id] ? profileMap[u.id].full_name : null,
        phone: profileMap[u.id] ? profileMap[u.id].phone : null,
        booking_count: bkCounts[u.id] || 0,
      })).sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

      return {
        statusCode: 200,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(customers),
      };
    }

    if (action === 'getCustomerBookings') {
      const { userId } = params;
      if (!userId) return { statusCode: 400, body: 'userId required' };
      const res = await supaFetch(`/rest/v1/bookings?user_id=eq.${userId}&select=*&order=created_at.desc`);
      const data = await res.json();
      return {
        statusCode: 200,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Array.isArray(data) ? data : []),
      };
    }

    if (action === 'deleteCustomer') {
      const { userId } = params;
      if (!userId) return { statusCode: 400, body: 'userId required' };
      // Deleting from auth.users cascades to profiles and bookings
      const res = await supaFetch(`/auth/v1/admin/users/${userId}`, { method: 'DELETE' });
      if (!res.ok) {
        const err = await res.text();
        return { statusCode: res.status, headers: { 'Content-Type': 'application/json' }, body: err };
      }
      return { statusCode: 200, body: '{}' };
    }

    return { statusCode: 400, body: 'Unknown action' };
  } catch (e) {
    return { statusCode: 500, body: e.message };
  }
};
