// Prices are set in US dollars (config/plans.json). Visitors see an estimate in
// their own currency (Cloudflare tells us their country), and payment is a bank
// transfer in euros to the Irish account, so the amount to send is worked out
// in euros at the day's European Central Bank rate.

const RATES_URL = 'https://api.frankfurter.dev/v1/latest?base=USD';
const RATES_TTL_S = 12 * 3600;
const FALLBACK_EUR = 0.95; // only if the rate service is down: errs on the side of the full price arriving

const EURO = 'AT BE BG CY DE EE ES FI FR GR HR IE IT LT LU LV MT NL PT SI SK'.split(' ');
// Countries whose currency the ECB publishes a daily rate for.
const COUNTRY_CURRENCY = {
  AU: 'AUD', BR: 'BRL', CA: 'CAD', CH: 'CHF', LI: 'CHF', CN: 'CNY', CZ: 'CZK', DK: 'DKK', GB: 'GBP', HK: 'HKD', HU: 'HUF',
  ID: 'IDR', IL: 'ILS', IN: 'INR', IS: 'ISK', JP: 'JPY', KR: 'KRW', MX: 'MXN', MY: 'MYR', NO: 'NOK', NZ: 'NZD',
  PH: 'PHP', PL: 'PLN', RO: 'RON', SE: 'SEK', SG: 'SGD', TH: 'THB', TR: 'TRY', ZA: 'ZAR'
};

export async function getRates() {
  const cache = caches.default;
  const key = new Request(RATES_URL);
  try {
    const hit = await cache.match(key);
    if (hit) return (await hit.json()).rates;
    const res = await fetch(RATES_URL, { cf: { cacheTtl: RATES_TTL_S } });
    if (!res.ok) return null;
    const body = await res.json();
    await cache.put(key, new Response(JSON.stringify(body), { headers: { 'Cache-Control': `max-age=${RATES_TTL_S}` } }));
    return body.rates;
  } catch {
    return null;
  }
}

export function visitorCurrency(request) {
  const country = request.cf?.country;
  if (EURO.includes(country)) return 'EUR';
  return COUNTRY_CURRENCY[country] || 'USD';
}

function fmt(amount, currency, digits = 0) {
  return new Intl.NumberFormat('en', { style: 'currency', currency, maximumFractionDigits: digits, minimumFractionDigits: digits }).format(amount);
}

export function usd(amount) {
  return fmt(amount, 'USD');
}

// "≈ ₹1,161" for an Indian visitor; '' for US visitors or when rates are unavailable.
export function localEstimate(amountUsd, currency, rates) {
  if (currency === 'USD' || !rates || !rates[currency]) return '';
  return `≈ ${fmt(amountUsd * rates[currency], currency)}`;
}

// What to transfer in euros: today's rate, rounded up to the next 50 cents.
export function eurDue(amountUsd, rates) {
  const rate = (rates && rates.EUR) || FALLBACK_EUR;
  return Math.ceil(amountUsd * rate * 2) / 2;
}

export function eur(amount) {
  return fmt(amount, 'EUR', 2);
}
