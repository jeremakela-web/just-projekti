const { rateLimit, globalLimit, tooMany, envInt } = require('../lib/ratelimit');

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;                       // purettu kuva
const MAX_BASE64_CHARS = Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 4;
const MAX_BODY_CHARS = MAX_BASE64_CHARS + 2000;
const B64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

const json = (statusCode, obj) => ({
  statusCode,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(obj),
});

// Tyyppi päätellään tiedoston ensimmäisistä tavuista, ei asiakkaan ilmoittamasta tyypistä.
function sniffImageType(buf) {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 8 && buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length >= 6 && /^GIF8[79]a$/.test(buf.slice(0, 6).toString('latin1'))) return 'image/gif';
  if (buf.length >= 12 && buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

const str = (v, max) => String(v == null ? '' : v).replace(/[<>]/g, '').trim().slice(0, max);

// Mallin JSON ei ole luotettavaa dataa: rajataan rakenne ja pituudet.
function sanitizeResult(parsed) {
  if (!parsed || typeof parsed !== 'object') return { unclear: true, services: [] };
  const services = Array.isArray(parsed.services) ? parsed.services.slice(0, 30) : [];
  const clean = services
    .filter((x) => x && typeof x === 'object')
    .map((x) => ({
      name: str(x.name, 100),
      price: str(x.price, 20),
      unit: str(x.unit, 30),
      description: str(x.description, 200),
    }))
    .filter((x) => x.name);
  const out = { services: clean };
  if (parsed.unclear === true || clean.length === 0) out.unclear = true;
  return out;
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, body: 'Method Not Allowed' };
  }

  if ((event.body || '').length > MAX_BODY_CHARS) {
    return json(413, { error: 'image_too_large' });
  }

  const perIp = await rateLimit(event, 'extract', { limit: envInt('EXTRACT_IP_LIMIT', 10), windowSec: 3600 });
  if (!perIp.allowed) return tooMany(perIp);
  const daily = await globalLimit('extract:day', { limit: envInt('LLM_DAILY_CAP_EXTRACT', 300), windowSec: 86400 });
  if (!daily.allowed) return tooMany(daily);

  let image;
  try {
    ({ image } = JSON.parse(event.body));
  } catch (e) {
    return json(400, { error: 'invalid_json' });
  }

  if (typeof image !== 'string' || !image) {
    return json(400, { error: 'image_required' });
  }
  if (image.length > MAX_BASE64_CHARS) {
    return json(413, { error: 'image_too_large' });
  }
  if (!B64_RE.test(image)) {
    return json(400, { error: 'invalid_image' });
  }

  const buf = Buffer.from(image, 'base64');
  if (buf.length > MAX_IMAGE_BYTES) {
    return json(413, { error: 'image_too_large' });
  }
  const type = sniffImageType(buf);
  if (!type) {
    // Tuntematon tyyppi hylätään (ei oletusta jpegiksi).
    return json(400, { error: 'unsupported_image_type' });
  }

  console.log('extract-pricing: image bytes', buf.length, 'type', type);

  const prompt = `Analysoi tämä hinnastokuva. Palauta JSON-muodossa lista palveluista ja niiden hinnoista.

Palauta VAIN JSON, ei muuta tekstiä:
{
  "services": [
    {
      "name": "palvelun nimi",
      "price": "hinta numeroina (esim. 50)",
      "unit": "yksikkö (esim. /auto, /tunti, /m2)",
      "description": "lyhyt kuvaus"
    }
  ]
}

Jos kuvasta ei löydy selkeitä hintoja tai kuva ei ole hinnasto, palauta:
{"unclear": true, "services": []}`;

  let res, data;
  try {
    res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': process.env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: 'claude-haiku-4-5-20251001',
        max_tokens: 1024,
        messages: [{
          role: 'user',
          content: [
            {
              type: 'image',
              source: { type: 'base64', media_type: type, data: image },
            },
            { type: 'text', text: prompt },
          ],
        }],
      }),
      signal: AbortSignal.timeout(25000),
    });
    data = await res.json();
  } catch (e) {
    console.error('extract-pricing: fetch error', e && e.name);
    return json(502, { error: 'upstream_error' });
  }

  if (!res.ok) {
    console.error('extract-pricing: Anthropic API status', res.status);
    return json(502, { error: 'upstream_error' });
  }

  const text = data.content?.[0]?.text ?? '';

  try {
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (!jsonMatch) throw new Error('no json in response');
    return json(200, sanitizeResult(JSON.parse(jsonMatch[0])));
  } catch (e) {
    console.error('extract-pricing: JSON parse of model response failed', e.message);
    return json(200, { unclear: true, services: [] });
  }
};
