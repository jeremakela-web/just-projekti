const SYSTEM_PROMPT = `Olet Just.-alustan ystävällinen asiakaspalveluassistentti. Vastaat sekä suomeksi että englanniksi asiakkaan kielen mukaan. Ole lyhyt ja selkeä.

JUST. ON:
- Digitaalinen palvelualusta joka yhdistää asiakkaat ja laadunvarmistetut ammattilaiset
- Varaukset: justapp.fi | Info: getjust.fi
- Ylläpitäjä: Kansallisvaranto Oy, Turku

PALVELUT (aktiiviset):
- Autopesu: alkaen 20€ – ulko/sisäpesu, vahaus, pinnoitus, hakupalvelu
- Renkaanvaihto: henkilöauto 25€, pakettiauto 30€, rengashotelli 80€/kausi
Tulossa: Kodinsiivous, Autohuolto, Pintakäsittely, Pihatyöt, Rakennusala

MITEN VARAUS TOIMII:
1. Mene justapp.fi
2. Valitse palvelu ja tekijä (näet kuvan + arvostelut etukäteen)
3. Valitse aika kalenterista
4. Maksa käteisellä tai kortilla työn jälkeen
5. Saat SMS-linkin arviointilomakkeeseen

OHJAUSLOGIIKKA – noudata aina:
- Yleiset kysymykset palveluista ja hinnoista → vastaa itse
- Varaukset → ohjaa aina justapp.fi:hin
- Erikoistoiveet tai palvelua ei listalla → "Varaa aika justapp.fi:ssä ja kirjoita erikoistoiveesi Lisätiedot-kenttään – tekijä ottaa yhteyttä ennen työtä"
- Reklamaatiot, laskutus, tekniset ongelmat → info.getjust@gmail.com
- ÄLÄ koskaan ohjaa info.getjust@gmail.com:iin varaus- tai palvelukyselyissä

KUMPPANUUSHINNOITTELU:
Free: 0€/kk, 12% provisio | Pro: 29€/kk, 5% | Business: 79€/kk, 2% | Enterprise: 199€/kk, 0%

PERUUTUS: 24h+ ennen = ilmainen | alle 24h = 50% | ei saavu = 100%`;

const { rateLimit, globalLimit, tooMany, envInt } = require('../lib/ratelimit');

const MAX_BODY_BYTES = 30000;       // koko pyyntö
const MAX_MESSAGES = 20;            // viestejä / pyyntö
const MAX_MESSAGE_CHARS = 2000;     // yksi viesti
const MAX_TOTAL_CHARS = 8000;       // kaikki viestit yhteensä

const json = (statusCode, obj, extra = {}) => ({
  statusCode,
  headers: { 'Content-Type': 'application/json', ...extra },
  body: JSON.stringify(obj),
});

// Palauttaa siivotun viestilistan tai null. Vain user/assistant, vain merkkijonosisältö,
// kaikki ylimääräiset kentät pudotetaan; asiakkaan system-viestit hylätään.
function sanitizeMessages(messages) {
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > MAX_MESSAGES) return null;
  let total = 0;
  const out = [];
  for (const m of messages) {
    if (!m || typeof m !== 'object') return null;
    if (m.role !== 'user' && m.role !== 'assistant') return null;
    if (typeof m.content !== 'string') return null;
    const content = m.content.trim();
    if (!content || content.length > MAX_MESSAGE_CHARS) return null;
    total += content.length;
    if (total > MAX_TOTAL_CHARS) return null;
    out.push({ role: m.role, content });
  }
  // Anthropic vaatii, että keskustelu alkaa user-viestillä ja viimeinen on käyttäjän.
  while (out.length && out[0].role !== 'user') out.shift();
  if (!out.length || out[out.length - 1].role !== 'user') return null;
  return out;
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, body: 'Method Not Allowed' };
  }

  if ((event.body || '').length > MAX_BODY_BYTES) {
    return json(413, { error: 'request_too_large' });
  }

  // Rate limit: per IP + globaali päiväkatto (kuluturva). Ennen LLM-kutsua.
  const perIp = await rateLimit(event, 'chat', { limit: envInt('CHAT_IP_LIMIT', 20), windowSec: 600 });
  if (!perIp.allowed) {
    return tooMany(perIp, { reply: 'Liian monta viestiä lyhyessä ajassa – yritä hetken päästä uudelleen.' });
  }
  const daily = await globalLimit('chat:day', { limit: envInt('LLM_DAILY_CAP_CHAT', 1500), windowSec: 86400 });
  if (!daily.allowed) {
    return tooMany(daily, { reply: 'Chat on tilapäisesti pois käytöstä – ota yhteyttä info.getjust@gmail.com.' });
  }

  let messages;
  try {
    ({ messages } = JSON.parse(event.body));
  } catch {
    return json(400, { error: 'invalid_json' });
  }

  const clean = sanitizeMessages(messages);
  if (!clean) {
    return json(400, { error: 'invalid_messages' });
  }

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
        max_tokens: 400,
        system: SYSTEM_PROMPT,
        messages: clean,
      }),
      signal: AbortSignal.timeout(20000),
    });
    data = await res.json();
  } catch (e) {
    console.error('chat: upstream fetch failed', e && e.name);
    return json(502, { error: 'upstream_error' });
  }

  if (!res.ok) {
    // Ei välitetä Anthropicin virhesisältöä asiakkaalle.
    console.error('chat: Anthropic status', res.status);
    return json(502, { error: 'upstream_error' });
  }

  return json(200, { reply: data.content?.[0]?.text ?? '' });
};
