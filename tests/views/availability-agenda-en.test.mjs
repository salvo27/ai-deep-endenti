import { describe, it, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { useLanguage } from '../setup/language.mjs';
import { setupDom, flush, text, byText } from '../setup/dom.mjs';
import { italianWords } from '../setup/italian.mjs';
import { ME, OTHER, PROJECT, item, members } from '../setup/fixtures.mjs';

// Su un dispositivo in inglese: la lingua si decide quando il sito si carica, per questo i moduli arrivano dopo la scelta.
useLanguage('en');

let api;
let store;
let router;
let app;
let av;
let original;
let outlet;
let next;

const MINE = 'aaaaaaaa-0000-4000-8000-000000000001';
const THEIRS = 'aaaaaaaa-0000-4000-8000-000000000002';
const EVENT = 'eeeeeeee-0000-4000-8000-000000000001';
const EVENT2 = 'eeeeeeee-0000-4000-8000-000000000002';
const TEAM = '#/squadra/disponibilita';
const MINE_VIEW = '#/squadra/disponibilita?vista=miei';

before(async () => {
  setupDom();
  ({ api } = await import('../../assets/js/lib/api.js'));
  store = await import('../../assets/js/store.js');
  router = await import('../../assets/js/router.js');
  app = await import('../../assets/js/app.js');
  av = await import('../../assets/js/availability.js');
  original = { ...api };
  router.clearRoutes();
  app.registerRoutes();
});

beforeEach(async () => {
  globalThis.__fakeSupabase.reset();
  store.resetStore();
  store.state.user = { id: ME };
  store.setProject({ id: PROJECT, name: 'Alpha', role: 'admin' });
  store.setMembers(members());
  localStorage.clear();
  api.listRevisions = async () => [];
  next = av.addDays(av.thisMonday(), 7);
  outlet = document.createElement('main');
  document.body.querySelectorAll('dialog, .toasts').forEach((d) => d.remove());
  await router.startRouter(outlet, { fallback: app.notFoundView });
});

afterEach(() => {
  router.stopRouter();
  Object.assign(api, original);
  outlet.remove();
  history.replaceState(null, '', '#/');
});

async function visit(hash) {
  await router.render(hash);
  await flush(5);
  return text(outlet);
}

// What is read, screen readers included, without the parts of other modules (avatars).
function readable(root) {
  const copy = root.cloneNode(true);
  copy.querySelectorAll('.avatar').forEach((el) => el.remove());
  const labels = [...copy.querySelectorAll('[aria-label]')].map((el) => el.getAttribute('aria-label'));
  return [copy.textContent, ...labels].join(' ');
}
const leftovers = (root) => italianWords(readable(root));

const cell = (day, hour) => outlet.querySelector(`.av-cell[data-day="${day}"][data-hour="${hour}"]`);
const detail = () => text(outlet.querySelector('.av-detail'));
const scheduleLinks = (root) => [...root.querySelectorAll('a')].filter((a) => text(a) === 'Schedule here');

function availability(id, userId, data) {
  store.applyItem(item({ id, kind: 'availability', title: 'Impegni', created_by: userId, updated_by: userId, data, updated_at: new Date().toISOString() }));
}
function event(id, title, day, data) {
  store.applyItem(item({ id, kind: 'event', title, data: { date: av.addDays(next, day), start: 1080, end: 1140, participants: [ME], ...data } }));
}

async function nextWeek() {
  outlet.querySelector('button[aria-label="Next week"]').click();
  await flush(1);
}

describe('eventi dell Agenda negli orari della squadra, in inglese', () => {
  it('il dettaglio dell ora dice in inglese chi è in quale evento e porta al nuovo evento', async () => {
    availability(MINE, ME, { busy: {} });
    availability(THEIRS, OTHER, { busy: {} });
    event(EVENT, 'Supplier call', 2, { participants: [ME, OTHER] });
    event(EVENT2, 'Exam', 2, { start: 1095, end: 1200 });
    await visit(TEAM);
    await nextWeek();
    cell(2, 18).click();
    assert.match(detail(), /In an event: Anna \(“Supplier call”, “Exam”\), Bruno \(“Supplier call”\)/);
    const wednesday = av.addDays(next, 2);
    const [link] = scheduleLinks(outlet.querySelector('.av-detail'));
    assert.equal(link.getAttribute('href'), `#/nuovo/event?data=${wednesday}&dalle=18&alle=19&chi=disponibilita`);
    assert.equal(link.getAttribute('aria-label'), `Schedule here: ${av.slotLabel(wednesday, 18, 19)}`);
    assert.match(link.getAttribute('aria-label'), /^Schedule here: Wednesday \d+ \w+, 18:00-19:00$/);
    assert.ok(scheduleLinks(outlet.querySelector('.av-best-card')).length > 0);
    assert.deepEqual(leftovers(outlet.querySelector('.tab-body')), []);
  });

  it('i miei impegni rimandano all Agenda in inglese, che si chiama Calendar', async () => {
    await visit(MINE_VIEW);
    const link = byText(outlet, 'a', 'Go to the Calendar');
    assert.equal(link.getAttribute('href'), '#/squadra/agenda');
    assert.match(text(link.parentElement), /^Hours marked here have no name\. An event with a title, which the whole project sees, goes in the Calendar\. Go to the Calendar$/);
    assert.deepEqual(leftovers(link.parentElement), []);
  });
});
