// jobbotapp.pages.dev: the Worker answers the API, sign-in, the Gmail callback
// and the legal pages; everything else is the React app's static files
// (Pages serves index.html for app routes like /app/profile). Every response
// gets the security headers.
const TO_WORKER = /^\/(api|auth)\/|^\/app\/email\/callback$|^\/(privacy|terms)\/?$/;

// The app's own scripts, styles, fonts and images only (plus Turnstile and Cloudflare
// Web Analytics); nobody may frame it.
const CSP = [
  "default-src 'self'", "script-src 'self' https://challenges.cloudflare.com https://static.cloudflareinsights.com", "frame-src https://challenges.cloudflare.com", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:",
  "font-src 'self' data:", "connect-src 'self' https://cloudflareinsights.com", "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'",
  "form-action 'self' https://accounts.google.com",
].join('; ');

function secure(res, html) {
  const out = new Response(res.body, res);
  const h = out.headers;
  h.set('X-Frame-Options', 'DENY');
  h.set('X-Content-Type-Options', 'nosniff');
  h.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  h.set('Permissions-Policy', 'camera=(), geolocation=(), payment=(), microphone=(self)');
  if (html && !h.has('Content-Security-Policy')) h.set('Content-Security-Policy', CSP);
  return out;
}

// Pages' static files ignore Range requests, and Safari (iPhone, iPad, Mac) won't
// play a video without them: answer byte ranges of the landing video here.
async function video(request, env) {
  const res = await env.ASSETS.fetch(request);
  const m = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('Range') || '');
  if (res.status !== 200 || !m || (!m[1] && !m[2])) {
    const out = new Response(res.body, res);
    out.headers.set('Accept-Ranges', 'bytes');
    return out;
  }
  const buf = await res.arrayBuffer();
  const size = buf.byteLength;
  let start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  let end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (start >= size || start > end) {
    return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
  }
  const headers = new Headers(res.headers);
  headers.set('Accept-Ranges', 'bytes');
  headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
  headers.set('Content-Length', String(end - start + 1));
  return new Response(request.method === 'HEAD' ? null : buf.slice(start, end + 1), { status: 206, headers });
}

// Cloudflare Web Analytics (page views, visitors, referrers, countries; no cookies):
// its beacon goes on every page once CF_BEACON_TOKEN (wrangler.toml [vars]) is set.
function beacon(res, token) {
  const tag = `<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='${JSON.stringify({ token })}'></script>`;
  return new HTMLRewriter().on('body', { element: (el) => el.append(tag, { html: true }) }).transform(res);
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    let res = TO_WORKER.test(pathname) ? await env.API.fetch(request)
      : pathname.startsWith('/video/') ? await video(request, env)
      : await env.ASSETS.fetch(request);
    const html = (res.headers.get('Content-Type') || '').includes('text/html');
    if (html && /^[a-f0-9]{32}$/.test(env.CF_BEACON_TOKEN || '')) res = beacon(res, env.CF_BEACON_TOKEN);
    return secure(res, html);
  },
};
