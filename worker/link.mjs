// Worker del link condiviso dei questionari, https://<worker>/s/<codice>: le app di messaggi non eseguono JavaScript e il
// codice dopo # della pagina pubblica non arriva a nessun server, quindi l'anteprima con titolo, testo e immagine la scrive
// questo Worker. Li chiede al database (public_survey_preview, solo questionari aperti) e poi apre la pagina.
// The token reaches only this Worker and Supabase; the survey page still gets it after #, as before.
import { CONFIG } from '../assets/js/config.js';

const TOKEN_RE = /^\/s\/([A-Za-z0-9_-]{22})$/;
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const IMAGE_RE = new RegExp(`^${UUID}/${UUID}\\.jpg$`);
const MAX_TITLE = 300;
const MAX_TEXT = 300;
const TIMEOUT_MS = 4000;

// The same words as q.html, which tests/unit/link-worker.test.mjs keeps in step.
const SITE_NAME = 'Survey · Questionario';
const DESCRIPTION = "Answers are anonymous, and the start tells you how long it takes. · Le risposte sono anonime e all'inizio trovi quanto tempo serve.";
const REDIRECT = "location.replace(document.getElementById('go').href)";

const escape = (text) => text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const storageUrl = (path) => `${CONFIG.supabaseUrl}/storage/v1/object/public/questionari-immagini/${path}`;
const defaultImage = () => new URL('assets/img/anteprima-questionario.png', CONFIG.surveyPageUrl).href;

let scriptHash;
async function redirectHash() {
  if (!scriptHash) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(REDIRECT));
    scriptHash = btoa(String.fromCharCode(...new Uint8Array(digest)));
  }
  return scriptHash;
}

// Solo un titolo vero e un percorso dello spazio dei questionari: tutto il resto vale come «nessuna anteprima».
function previewOf(data) {
  if (!data || typeof data !== 'object' || data.status !== 'aperto') return null;
  const title = typeof data.title === 'string' ? data.title.trim() : '';
  if (!title || title.length > MAX_TITLE) return null;
  if (typeof data.image !== 'string' || !IMAGE_RE.test(data.image)) return null;
  // Un testo malformato vale come nessun testo, senza togliere titolo e immagine.
  const text = typeof data.text === 'string' ? data.text.trim() : '';
  return { title, image: data.image, text: text && text.length <= MAX_TEXT ? text : null };
}

async function loadPreview(token, fetch) {
  try {
    const res = await fetch(`${CONFIG.supabaseUrl}/rest/v1/rpc/public_survey_preview`, {
      method: 'POST',
      headers: { apikey: CONFIG.supabaseAnonKey, authorization: `Bearer ${CONFIG.supabaseAnonKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ p_token: token }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const preview = previewOf(await res.json());
    if (!preview) return null;
    const image = await fetch(storageUrl(preview.image), { method: 'HEAD', signal: AbortSignal.timeout(TIMEOUT_MS) });
    return { title: preview.title, text: preview.text, image: image.ok ? storageUrl(preview.image) : defaultImage() };
  } catch {
    return null;
  }
}

function page(token, preview) {
  const title = escape(preview?.title ?? SITE_NAME);
  const image = escape(preview?.image ?? defaultImage());
  const target = escape(`${CONFIG.surveyPageUrl}#${token}`);
  const description = escape(preview?.text ?? DESCRIPTION);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${title}</title>
<meta name="description" content="${description}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${escape(SITE_NAME)}">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${description}">
<meta property="og:image" content="${image}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${title}">
<meta name="twitter:card" content="summary_large_image">
</head>
<body>
<p><a id="go" href="${target}">${title}</a></p>
<script>${REDIRECT}</script>
</body>
</html>
`;
}

const NOT_FOUND = () =>
  new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' } });

export async function handle(request, { fetch = globalThis.fetch } = {}) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } });
  }
  const match = new URL(request.url).pathname.match(TOKEN_RE);
  if (!match) return NOT_FOUND();
  const token = match[1];
  const html = page(token, await loadPreview(token, fetch));
  const headers = {
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy': `default-src 'none'; script-src 'sha256-${await redirectHash()}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'x-robots-tag': 'noindex, nofollow',
    'cache-control': 'public, max-age=60',
  };
  return new Response(request.method === 'HEAD' ? null : html, { status: 200, headers });
}

export default { fetch: (request) => handle(request) };
