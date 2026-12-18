import { test, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setupDom, flush } from '../setup/dom.mjs';
import { EVENT_IDS, IDS, ME, boardItems, eventItems, members, mondayKey, revision, shiftDay, XSS } from '../setup/fixtures.mjs';

// fileURLToPath and not .pathname: on Windows the pathname starts with /C:/ and the files are not found.
const ROOT = fileURLToPath(new URL('../../', import.meta.url));

function sourceFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sourceFiles(path) : path.endsWith('.js') || path.endsWith('.ts') ? [path] : [];
  });
}

let api;
let store;
let router;
let app;
let original;
let outlet;

before(async () => {
  setupDom();
  ({ api } = await import('../../assets/js/lib/api.js'));
  store = await import('../../assets/js/store.js');
  router = await import('../../assets/js/router.js');
  app = await import('../../assets/js/app.js');
  original = { ...api };
  router.clearRoutes();
  app.registerRoutes();
});

beforeEach(async () => {
  store.resetStore();
  store.state.user = { id: ME };
  store.setMembers(members().map((m) => ({ ...m, display_name: `${m.display_name} ${XSS}` })));
  boardItems({ xss: true }).forEach((i) => store.applyItem(i));
  // Next week's events: all of them in the agenda, whatever the day the tests run.
  eventItems({ monday: shiftDay(mondayKey(), 7), xss: true }).forEach((i) => store.applyItem(i));
  api.listRevisions = async () => [revision({ title: XSS, message: XSS })];
  api.itemHistory = async () => [revision({ title: XSS, data: { pitch: XSS } })];
  api.listComments = async (id) => [{ id: 'c0000000-0000-4000-8000-000000000001', item_id: id, author_id: ME, body: XSS, created_at: '2026-10-17T10:00:00Z' }];
  api.activitySince = async () => [];
  api.auditLog = async () => [];
  api.membersOverview = async () => members().map((m) => ({ ...m, display_name: `${m.display_name} ${XSS}` }));
  api.listFactors = async () => [{ id: 'f1', factor_type: 'totp', status: 'verified', friendly_name: XSS, created_at: '2026-10-01T10:00:00Z' }];
  api.aiUsageLastDay = async () => 0;
  outlet = document.createElement('main');
  document.body.append(outlet);
  await router.startRouter(outlet, { fallback: app.notFoundView });
});

afterEach(() => {
  router.stopRouter();
  outlet.remove();
  Object.assign(api, original);
});

test('content written by users never becomes HTML on any page', async () => {
  const pages = [
    '#/',
    '#/idee',
    '#/idee?vista=tabella',
    ...['panoramica', 'canvas', 'esperimenti', 'interviste', 'voti', 'commenti', 'storico'].map((t) => `#/idea/${IDS.idea}/${t}`),
    `#/elemento/${IDS.canvas}`,
    `#/elemento/${IDS.experiment}`,
    `#/elemento/${IDS.interview}/commenti`,
    '#/esperimenti',
    '#/interviste',
    '#/decisioni',
    '#/valutazione',
    '#/generatore',
    '#/storico',
    `#/storico/${IDS.idea}`,
    `#/diff/${IDS.idea}/1`,
    '#/cestino',
    '#/team',
    '#/profilo',
    `#/modifica/${IDS.idea}`,
    '#/squadra/agenda?modo=elenco',
    '#/squadra/agenda?vista=miei&modo=elenco',
    `#/squadra/agenda?modo=settimana&data=${shiftDay(mondayKey(), 7)}`,
    `#/squadra/agenda?vista=miei&modo=settimana&data=${shiftDay(mondayKey(), 7)}`,
    `#/squadra/agenda?modo=giorno&data=${shiftDay(mondayKey(), 10)}`,
    `#/squadra/agenda?modo=mese&data=${shiftDay(mondayKey(), 7)}`,
    `#/elemento/${EVENT_IDS.team}`,
    `#/elemento/${EVENT_IDS.single}`,
    `#/modifica/${EVENT_IDS.team}`,
  ];
  let shownAsText = 0;
  for (const page of pages) {
    await router.render(page);
    await flush(5);
    assert.equal(document.querySelector('img[src="x"]'), null, page);
    assert.equal(window.__xss, undefined, page);
    if (document.body.textContent.includes('<img src=x')) shownAsText += 1;
  }
  assert.ok(shownAsText >= pages.length - 2, `il testo malevolo deve comparire come testo: ${shownAsText}`);
});

// The calendar of the Agenda draws titles, places and names in blocks, bars, chips, the labels screen readers hear and the
// window of an event: all of it stays text, in the week, the day and the month.
test('hostile titles, places and names stay text in the week, day and month of the agenda and in the window of an event', async () => {
  const next = shiftDay(mondayKey(), 7);
  const pages = [
    [`#/squadra/agenda?modo=settimana&data=${next}`, '.ag-block, .ag-bar'],
    [`#/squadra/agenda?modo=giorno&data=${shiftDay(next, 3)}`, '.ag-block'],
    [`#/squadra/agenda?modo=giorno&data=${shiftDay(next, 5)}`, '.ag-bar'],
    [`#/squadra/agenda?modo=mese&data=${next}`, '.ag-chip'],
  ];
  for (const [page, selector] of pages) {
    await router.render(page);
    await flush(5);
    const events = [...outlet.querySelectorAll(selector)];
    assert.ok(events.length > 0, `${page}: nessun evento`);
    assert.ok(events.every((el) => el.textContent.includes(XSS) && el.getAttribute('aria-label').includes(XSS)), `${page}: titolo come testo`);
    assert.equal(outlet.querySelector('img'), null, page);
    for (const el of events) {
      el.click();
      const dialog = document.querySelector('dialog.ag-dialog-window');
      assert.ok(dialog.querySelector('h2').textContent.includes(XSS), `${page}: titolo della finestra`);
      assert.ok(dialog.querySelector('.ag-dialog-fields').textContent.includes(XSS), `${page}: nomi e luogo della finestra`);
      assert.equal(dialog.querySelector('img'), null, page);
      assert.equal(document.querySelector('img[src="x"]'), null, page);
      dialog.querySelector('.modal-header button').click();
    }
    assert.equal(window.__xss, undefined, page);
  }
});

test('no source file builds HTML from strings or evaluates code', () => {
  const forbidden = [/\.innerHTML\s*=/, /outerHTML\s*=/, /insertAdjacentHTML/, /document\.write/, /\beval\(/, /new Function\(/, /setAttribute\(\s*['"]style['"]/];
  const files = [...sourceFiles(join(ROOT, 'assets/js')), ...sourceFiles(join(ROOT, 'supabase/functions'))];
  assert.ok(files.length > 20);
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    for (const pattern of forbidden) assert.doesNotMatch(source, pattern, `${file}: ${pattern}`);
  }
});

test('views fill elements through the null-safe helpers', () => {
  for (const file of sourceFiles(join(ROOT, 'assets/js'))) {
    const source = readFileSync(file, 'utf8');
    const name = file.split(sep).join('/');
    if (!name.endsWith('lib/dom.js') && !name.endsWith('router.js')) assert.doesNotMatch(source, /\.replaceChildren\(/, `${file}: usa mount()`);
  }
});

test('the page declares a strict Content Security Policy', () => {
  const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
  const csp = html.match(/Content-Security-Policy"\s+content="([^"]+)"/)[1];
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /script-src 'self' https:\/\/cdn\.jsdelivr\.net;/);
  assert.match(csp, /style-src 'self';/);
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /base-uri 'none'/);
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval|\*/);
  assert.doesNotMatch(html, /<script(?![^>]*type="module"[^>]*src=)/);
  assert.match(html, /name="referrer" content="no-referrer"/);
});

test('the public configuration contains only the anon key', () => {
  const config = readFileSync(join(ROOT, 'assets/js/config.js'), 'utf8');
  const jwt = config.match(/'(eyJ[^']+)'/)[1];
  const payload = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString());
  assert.equal(payload.role, 'anon');
  assert.doesNotMatch(config, /service_role|sk-ant|ANTHROPIC/i);
  for (const file of sourceFiles(join(ROOT, 'assets/js'))) {
    assert.doesNotMatch(readFileSync(file, 'utf8'), /sk-ant-[a-z0-9]/i, file);
  }
});

test('external scripts are pinned to exact versions', () => {
  const files = [...sourceFiles(join(ROOT, 'assets/js')), join(ROOT, 'supabase/functions/claude/index.ts'), join(ROOT, 'supabase/functions/notify/index.ts')];
  for (const file of files) {
    for (const [, spec] of readFileSync(file, 'utf8').matchAll(/from '((?:https|npm):[^']+)'/g)) {
      assert.match(spec, /@\d+\.\d+\.\d+/, `${file}: ${spec}`);
    }
  }
});

test('every public table in the schema has row level security', () => {
  const schema = readFileSync(join(ROOT, 'supabase/schema.sql'), 'utf8');
  const tables = [...schema.matchAll(/create table if not exists public\.(\w+)/g)].map((m) => m[1]);
  assert.deepEqual(tables.sort(), [
    'ai_usage', 'audit_log', 'chat_messages', 'chat_reads', 'chats', 'comments', 'email_prefs', 'email_weekly', 'items', 'member_activity', 'members', 'mentions',
    'platform_admins', 'profiles', 'projects', 'revisions',
    'survey_counts', 'survey_event_counts', 'survey_events', 'survey_limits', 'survey_responses', 'survey_salts',
  ]);
  for (const table of tables) {
    assert.match(schema, new RegExp(`alter table public\\.${table} enable row level security`), table);
    assert.match(schema, new RegExp(`^revoke all on [^;]*public\\.${table}\\b[^;]* from anon;`, 'm'), `${table}: permessi di anon non revocati`);
  }
  assert.match(schema, /coalesce\(auth\.jwt\(\) ->> 'aal', ''\) = 'aal2'/);
});

test('the only grants to anon are the four functions of the public survey link', () => {
  const schema = readFileSync(join(ROOT, 'supabase/schema.sql'), 'utf8');
  const toAnon = [...schema.matchAll(/^grant ([^;]+?) to ([^;]+);$/gm)].filter((m) => /\banon\b/.test(m[2])).map((m) => m[1]);
  assert.deepEqual(toAnon, [
    'execute on function public.public_survey(text)',
    'execute on function public.submit_survey(text, jsonb, jsonb)',
    'execute on function public.survey_event(text, text)',
    'execute on function public.public_survey_preview(text)',
  ]);
  for (const name of ['public_survey', 'submit_survey', 'survey_event', 'public_survey_preview']) {
    const body = schema.match(new RegExp(`create or replace function public\\.${name}\\([^]*?\\$\\$;`))[0];
    assert.match(body, /security definer\nset search_path = ''/, `${name}: security definer con search_path vuoto`);
  }
});

test('the public survey module loads only the configuration and the same pinned Supabase client as the site', () => {
  const source = readFileSync(join(ROOT, 'assets/js/public/survey-api.js'), 'utf8');
  const site = readFileSync(join(ROOT, 'assets/js/lib/supabase.js'), 'utf8');
  const imports = [...source.matchAll(/(?:import|export)\s[^'"]*?from\s*'([^']+)'|import\s*'([^']+)'/g)].map((m) => m[1] || m[2]);
  const cdn = site.match(/from '(https:[^']+)'/)[1];
  assert.deepEqual(imports, [cdn, '../config.js'], 'niente login, stato o dati del sito nella pagina pubblica');
  assert.doesNotMatch(source, /\.from\(|\.storage|functions\.invoke|signIn/, 'solo chiamate alle funzioni pubbliche');
  assert.match(source, /\$\{CONFIG\.supabaseUrl\}\/storage\/v1\/object\/public\/questionari-immagini\/\$\{path\}/, 'immagini solo dallo spazio pubblico dei questionari');
});

test('GitHub Actions are pinned to full commit SHAs and the workflow starts read-only', () => {
  const dir = join(ROOT, '.github/workflows');
  const files = readdirSync(dir).filter((f) => f.endsWith('.yml'));
  assert.ok(files.length > 0);
  for (const file of files) {
    const source = readFileSync(join(dir, file), 'utf8');
    const uses = [...source.matchAll(/uses:\s*(\S+)/g)].map((m) => m[1]);
    assert.ok(uses.length > 0, file);
    for (const ref of uses) assert.match(ref, /@[0-9a-f]{40}$/, `${file}: ${ref}`);
    assert.match(source, /^permissions:\n {2}contents: read$/m, `${file}: permessi predefiniti di sola lettura`);
    assert.doesNotMatch(source, /pull_request_target/, `${file}: pull_request_target espone i segreti`);
  }
});

test('auth config closes signups but keeps email and password login on', () => {
  const config = readFileSync(join(ROOT, 'supabase/config.toml'), 'utf8');
  const section = (name) => config.split(/^\[/m).find((s) => s.startsWith(`${name}]`)) || '';
  assert.match(section('auth'), /^enable_signup = false$/m, 'registrazioni pubbliche chiuse');
  assert.match(section('auth.email'), /^enable_signup = true$/m, 'su Supabase questa voce accende il login con email');
  assert.match(section('auth.mfa.totp'), /^enroll_enabled = true$/m);
  assert.match(section('auth'), /^minimum_password_length = 12$/m);
});

test('the page shows a loader at once and preloads every module, so a refresh is never blank for long', async () => {
  const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
  assert.match(html, /<div id="app" class="root">\s*<div class="boot" role="status">/);
  const { moduleGraph } = await import('../../scripts/update-preload.mjs');
  const preloaded = [...html.matchAll(/<link rel="modulepreload" href="([^"]+)" \/>/g)].map((m) => m[1]);
  const { local, remote } = moduleGraph();
  assert.deepEqual(preloaded.filter((href) => !href.startsWith('https://')), local, 'elenco non aggiornato: esegui npm run preload');
  for (const url of remote) assert.ok(preloaded.includes(url), `manca ${url}`);
  for (const href of preloaded.filter((h) => h.startsWith('https://'))) assert.match(href, /^https:\/\/cdn\.jsdelivr\.net\/npm\/[^/]+(?:\/[^/]+)?@\d+\.\d+\.\d+\/\+esm$/, href);
});
