import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { handle } from '../../worker/link.mjs';
import { CONFIG } from '../../assets/js/config.js';

const TOKEN = 'TokenAnteprimaAperto01';
const IMAGE = 'aaaaaaaa-0000-4000-8000-000000000001/1d12535a-998c-8f8c-f417-d75e243fbd6a.jpg';
const STORAGE = `${CONFIG.supabaseUrl}/storage/v1/object/public/questionari-immagini/`;
const DEFAULT_IMAGE = new URL('assets/img/anteprima-questionario.png', CONFIG.surveyPageUrl).href;
const Q_HTML = readFileSync(new URL('../../q.html', import.meta.url), 'utf8');

// A fake network: the RPC answers `survey` (or fails as told), the image exists unless `image: 404`.
function network({ survey = { status: 'aperto', title: 'Turni in reparto', image: IMAGE }, rpc = 200, image = 200, throws = false } = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (throws) throw new TypeError('fetch failed');
    if (String(url).includes('/rest/v1/rpc/')) {
      return new Response(typeof survey === 'string' ? survey : JSON.stringify(survey), { status: rpc, headers: { 'content-type': 'application/json' } });
    }
    return new Response(null, { status: image });
  };
  return { fetch, calls };
}

const get = (path, net, method = 'GET') => handle(new Request(`https://link.example${path}`, { method }), { fetch: net.fetch });
const meta = (html, property) => html.match(new RegExp(`<meta (?:property|name)="${property}" content="([^"]*)"`))?.[1] ?? null;
const text = (value) => value?.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&') ?? null;

test('an open survey: its title and its image in the preview, then the survey page', async () => {
  const net = network();
  const res = await get(`/s/${TOKEN}`, net);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'text/html; charset=utf-8');
  const html = await res.text();
  assert.equal(meta(html, 'og:title'), 'Turni in reparto');
  assert.equal(meta(html, 'og:image'), STORAGE + IMAGE);
  assert.equal(meta(html, 'og:image:width'), '1200');
  assert.equal(meta(html, 'og:image:height'), '630');
  assert.equal(meta(html, 'twitter:card'), 'summary_large_image');
  assert.match(html, /<title>Turni in reparto<\/title>/);
  assert.match(html, new RegExp(`<a id="go" href="${CONFIG.surveyPageUrl.replace(/[.?]/g, '\\$&')}#${TOKEN}">`));
});

test('the preview says what the survey page says about answers, in English and Italian', async () => {
  const html = await (await get(`/s/${TOKEN}`, network())).text();
  for (const name of ['og:description', 'og:site_name', 'description']) assert.equal(text(meta(html, name)), text(meta(Q_HTML, name)), name);
});

test('the database is asked only for this link, with the public key, and the image is only checked', async () => {
  const net = network();
  await get(`/s/${TOKEN}`, net);
  assert.equal(net.calls.length, 2);
  const [rpc, image] = net.calls;
  assert.equal(rpc.url, `${CONFIG.supabaseUrl}/rest/v1/rpc/public_survey_preview`);
  assert.equal(rpc.init.method, 'POST');
  assert.deepEqual(JSON.parse(rpc.init.body), { p_token: TOKEN });
  const headers = new Headers(rpc.init.headers);
  assert.equal(headers.get('apikey'), CONFIG.supabaseAnonKey);
  assert.equal(headers.get('authorization'), `Bearer ${CONFIG.supabaseAnonKey}`);
  assert.ok(rpc.init.signal instanceof AbortSignal, 'no time limit on the database');
  assert.equal(image.url, STORAGE + IMAGE);
  assert.equal(image.init.method, 'HEAD');
  assert.ok(image.init.signal instanceof AbortSignal, 'no time limit on the image');
});

test('a title is written as text: no tag or attribute of the page can come from it', async () => {
  const net = network({ survey: { status: 'aperto', title: `<script>alert(1)</script> & "x" 'y'`, image: IMAGE } });
  const html = await (await get(`/s/${TOKEN}`, net)).text();
  assert.doesNotMatch(html, /<script>alert/);
  assert.equal(meta(html, 'og:title'), '&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;x&quot; &#39;y&#39;');
});

test('until the site has drawn the image, the preview has the title and the image of the survey page', async () => {
  const html = await (await get(`/s/${TOKEN}`, network({ image: 404 }))).text();
  assert.equal(meta(html, 'og:title'), 'Turni in reparto');
  assert.equal(meta(html, 'og:image'), DEFAULT_IMAGE);
});

test('drafts, closed and unknown surveys get the preview of the survey page, without any title', async () => {
  for (const survey of [{ status: 'chiuso' }, { status: 'non_trovato' }]) {
    const net = network({ survey });
    const html = await (await get(`/s/${TOKEN}`, net)).text();
    assert.equal(meta(html, 'og:title'), meta(Q_HTML, 'og:title'));
    assert.equal(meta(html, 'og:image'), DEFAULT_IMAGE);
    assert.match(html, new RegExp(`#${TOKEN}"`), 'the survey page tells the respondent why');
    assert.equal(net.calls.length, 1, 'no image is checked');
  }
});

test('whatever the database answers, only a title and a path of the survey images pass', async () => {
  const bad = [
    { status: 'aperto', title: 'Turni', image: 'https://altro.example/x.jpg' },
    { status: 'aperto', title: 'Turni', image: `${IMAGE}?x=1` },
    { status: 'aperto', title: 'Turni', image: '../../x.jpg' },
    { status: 'aperto', title: 42, image: IMAGE },
    { status: 'aperto', title: '   ', image: IMAGE },
    { status: 'aperto', title: 'x'.repeat(301), image: IMAGE },
    'not json',
    null,
  ];
  for (const survey of bad) {
    const html = await (await get(`/s/${TOKEN}`, network({ survey }))).text();
    assert.equal(meta(html, 'og:title'), meta(Q_HTML, 'og:title'), JSON.stringify(survey));
    assert.equal(meta(html, 'og:image'), DEFAULT_IMAGE, JSON.stringify(survey));
  }
});

test('if the database fails or is unreachable the link still opens the survey', async () => {
  for (const net of [network({ rpc: 500 }), network({ rpc: 429 }), network({ throws: true })]) {
    const res = await get(`/s/${TOKEN}`, net);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.equal(meta(html, 'og:title'), meta(Q_HTML, 'og:title'));
    assert.match(html, new RegExp(`#${TOKEN}"`));
  }
});

test('anything that is not a survey link is not found, without asking the database', async () => {
  for (const path of ['/', '/s/', '/s/corto', `/s/${TOKEN}x`, `/s/${TOKEN}/altro`, `/s/${TOKEN.slice(0, 21)}%`, `/x/${TOKEN}`, '/favicon.ico']) {
    const net = network();
    const res = await get(path, net);
    assert.equal(res.status, 404, path);
    assert.equal(net.calls.length, 0, path);
    assert.doesNotMatch(await res.text(), /supabase|error|stack/i, path);
  }
});

test('only GET and HEAD', async () => {
  const net = network();
  const post = await get(`/s/${TOKEN}`, net, 'POST');
  assert.equal(post.status, 405);
  assert.equal(post.headers.get('allow'), 'GET, HEAD');
  const head = await get(`/s/${TOKEN}`, network(), 'HEAD');
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
});

test('the page runs only its own redirect, sends no referrer and stays out of search engines', async () => {
  const res = await get(`/s/${TOKEN}`, network());
  const html = await res.text();
  const scripts = [...html.matchAll(/<script>([^<]*)<\/script>/g)].map((m) => m[1]);
  assert.equal(scripts.length, 1);
  const hash = createHash('sha256').update(scripts[0]).digest('base64');
  const csp = res.headers.get('content-security-policy');
  assert.match(csp, /^default-src 'none'/);
  assert.match(csp, new RegExp(`script-src 'sha256-${hash.replace(/[+/]/g, '\\$&')}'`));
  assert.match(csp, /base-uri 'none'/);
  assert.match(csp, /form-action 'none'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.equal(meta(html, 'robots'), 'noindex, nofollow');
  assert.match(res.headers.get('cache-control'), /max-age=60/);
});

test('the text of the survey goes under the title; without it, or if malformed, the usual sentence', async () => {
  const own = await (await get(`/s/${TOKEN}`, network({ survey: { status: 'aperto', title: 'Qual è la tua esperienza?', text: '  Visite & pazienti.  ', image: IMAGE } }))).text();
  assert.equal(meta(own, 'og:title'), 'Qual è la tua esperienza?');
  assert.equal(meta(own, 'og:description'), 'Visite &amp; pazienti.');
  assert.equal(meta(own, 'description'), 'Visite &amp; pazienti.');
  for (const value of [null, 42, '   ', 'x'.repeat(301), { a: 1 }]) {
    const html = await (await get(`/s/${TOKEN}`, network({ survey: { status: 'aperto', title: 'Turni', text: value, image: IMAGE } }))).text();
    assert.equal(text(meta(html, 'og:description')), text(meta(Q_HTML, 'og:description')), JSON.stringify(value));
    assert.equal(meta(html, 'og:title'), 'Turni', 'a bad text does not cost the title');
    assert.equal(meta(html, 'og:image'), STORAGE + IMAGE, 'nor the image');
  }
});
