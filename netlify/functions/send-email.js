// Ilmoitus ylläpidolle kun uusi tekijä/yritys rekisteröityy lomakkeella
// (liity-tekijaksi.html kutsuu tätä "fire-and-forget"-tyylisesti, joten
// virhe ei estä rekisteröitymistä — mutta ilman tätä funktiota ilmoitus
// ei koskaan lähde).
//
// Ympäristömuuttujat (Netlify → Environment variables):
//   RESEND_API_KEY      — Resend.com API-avain (pakollinen)
//   RESEND_FROM_EMAIL   — lähettäjä, esim. "Just. <ilmoitukset@getjust.fi>"
//                         (domainin pitää olla vahvistettu Resendissä)
//   NOTIFY_EMAIL        — vastaanottaja (oletus: info.getjust@gmail.com)

const { rateLimit, tooMany, envInt } = require('../lib/ratelimit');

const MAX_BODY_BYTES = 10000;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

const esc = (v) =>
  String(v ?? '')
    .slice(0, 500)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, body: JSON.stringify({ error: 'Method not allowed' }) };
  }

  if ((event.body || '').length > MAX_BODY_BYTES) {
    return { statusCode: 413, body: JSON.stringify({ error: 'Request too large' }) };
  }

  // Rate limit per IP (oletus 5 / tunti): ilmoitus lähtee vain oikeasta rekisteröinnistä.
  const rl = await rateLimit(event, 'sendemail', { limit: envInt('SEND_EMAIL_IP_LIMIT', 5), windowSec: 3600 });
  if (!rl.allowed) return tooMany(rl);

  let d;
  try {
    d = JSON.parse(event.body || '{}');
  } catch {
    return { statusCode: 400, body: JSON.stringify({ error: 'Invalid JSON' }) };
  }
  if (!d || typeof d !== 'object' || Array.isArray(d)) {
    return { statusCode: 400, body: JSON.stringify({ error: 'Invalid body' }) };
  }

  // Honeypot: ihmiselle näkymätön kenttä. Jos täytetty, kyseessä on botti –
  // vastataan onnistuneesti mutta ei lähetetä mitään.
  if (typeof d.hp_url === 'string' && d.hp_url.trim() !== '') {
    return { statusCode: 200, body: JSON.stringify({ success: true }) };
  }

  // Pakolliset kentät: yhteyshenkilö ja kelvollinen sähköposti.
  if (typeof d.contact_name !== 'string' || !d.contact_name.trim() || d.contact_name.length > 200) {
    return { statusCode: 400, body: JSON.stringify({ error: 'contact_name required' }) };
  }
  if (typeof d.email !== 'string' || !EMAIL_RE.test(d.email.trim()) || d.email.length > 200) {
    return { statusCode: 400, body: JSON.stringify({ error: 'valid email required' }) };
  }

  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.RESEND_FROM_EMAIL;
  const to = process.env.NOTIFY_EMAIL || 'info.getjust@gmail.com';
  if (!apiKey || !from) {
    console.error('send-email: RESEND_API_KEY tai RESEND_FROM_EMAIL puuttuu');
    return { statusCode: 500, body: JSON.stringify({ error: 'Email not configured' }) };
  }

  const type = d.type === 'private' ? 'Yksityishenkilö' : 'Yritys';
  const categories = Array.isArray(d.service_categories)
    ? d.service_categories.join(', ')
    : d.service_categories;

  const html = `
    <h2>Uusi tekijä rekisteröitynyt (${esc(type)})</h2>
    <table cellpadding="6" style="border-collapse:collapse">
      <tr><td><b>Yhteyshenkilö</b></td><td>${esc(d.contact_name)}</td></tr>
      <tr><td><b>Yritys</b></td><td>${esc(d.company_name)}</td></tr>
      <tr><td><b>Sähköposti</b></td><td>${esc(d.email)}</td></tr>
      <tr><td><b>Puhelin</b></td><td>${esc(d.phone)}</td></tr>
      <tr><td><b>Palvelut</b></td><td>${esc(categories)}</td></tr>
      <tr><td><b>Kokemus</b></td><td>${esc(d.experience)}</td></tr>
    </table>
    <p>Tarkista ja hyväksy tekijä ylläpidossa: <a href="https://getjust.fi/admin">getjust.fi/admin</a></p>`;

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from,
        to: [to],
        subject: `Uusi tekijä: ${String(d.company_name || d.contact_name || '').slice(0, 80)}`,
        html,
        ...(d.email && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(d.email) ? { reply_to: d.email } : {}),
      }),
    });
    if (!res.ok) {
      console.error('send-email: Resend vastasi', res.status, await res.text().catch(() => ''));
      return { statusCode: 502, body: JSON.stringify({ error: 'Email provider error' }) };
    }
    return { statusCode: 200, body: JSON.stringify({ success: true }) };
  } catch (err) {
    console.error('send-email: epäonnistui', err);
    return { statusCode: 502, body: JSON.stringify({ error: 'Email send failed' }) };
  }
};
