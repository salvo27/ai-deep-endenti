import { describe, it, before, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { useLanguage } from '../setup/language.mjs';
import { setupDom, flush, text, byText } from '../setup/dom.mjs';
import { italianWords } from '../setup/italian.mjs';
import { ADVISOR, ME, OTHER, PROJECT, item, members } from '../setup/fixtures.mjs';

// Il calendario dell Agenda su un dispositivo in inglese: la lingua si decide quando il sito si carica, per questo i
// moduli arrivano dopo la scelta. Thursday 10 December 2026 at 10:00 in Italy (09:00 UTC).
useLanguage('en');

let api;
let store;
let router;
let app;
let original;
let outlet;

const NOW = new Date(Date.UTC(2026, 11, 10, 9, 0, 0));
const TODAY = '2026-12-10';
const at = (params) => `#/squadra/agenda?${params}`;
const ID = {
  team: 'e0000000-0000-4000-8000-000000000001',
  single: 'e0000000-0000-4000-8000-000000000002',
  days: 'e0000000-0000-4000-8000-000000000003',
};
const extraId = (n) => `e0000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`;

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
  mock.timers.enable({ apis: ['Date'], now: NOW });
  store.resetStore();
  store.state.user = { id: ME };
  store.setProject({ id: PROJECT, name: 'Northwind', role: 'admin' });
  store.setMembers(members());
  api.listRevisions = async () => [];
  document.body.querySelectorAll('dialog').forEach((d) => d.remove());
  outlet = document.createElement('main');
  document.body.append(outlet);
  await router.startRouter(outlet, { fallback: app.notFoundView });
});

afterEach(() => {
  router.stopRouter();
  Object.assign(api, original);
  outlet.remove();
  document.body.querySelectorAll('dialog').forEach((d) => d.remove());
  mock.timers.reset();
  history.replaceState(null, '', '#/');
});

async function visit(hash) {
  await router.render(hash);
  await flush(5);
  return text(outlet);
}

const event = (id, title, data, over = {}) => item({ id, kind: 'event', title, data, ...over });
function sample() {
  [
    event(ID.team, 'Meeting with the mentor', { date: TODAY, start: 1080, end: 1140, participants: [ME, OTHER], place: 'https://meet.example.com/north' }),
    event(ID.single, 'Calculus exam', { date: '2026-12-11', start: 540, end: 720, participants: [OTHER], place: 'Room 3' }, { created_by: OTHER, updated_by: OTHER }),
    event(ID.days, 'Trade fair', { date: '2026-12-12', end_date: '2026-12-14', participants: [ME, ADVISOR] }),
    ...[1, 2, 3, 4, 5].map((n) => event(extraId(n), `Call ${n}`, { date: '2026-12-15', start: 480 + n * 60, end: 540 + n * 60, participants: [ME] })),
  ].forEach((row) => store.applyItem(row));
}

// Everything read on the page and in the window of an event, in the text and in the attributes screen readers use.
function leftovers(root) {
  const attributes = [...root.querySelectorAll('[aria-label],[title],[placeholder]')].flatMap((el) =>
    ['aria-label', 'title', 'placeholder'].map((name) => el.getAttribute(name)).filter(Boolean),
  );
  return italianWords([root.textContent, ...attributes].join(' '));
}
const period = () => text(outlet.querySelector('.ag-period'));
const navLabel = (which) => outlet.querySelector(`.ag-nav .ag-${which}`).getAttribute('aria-label');
const dialog = () => document.querySelector('dialog.ag-dialog-window');

describe('calendario dell agenda in inglese', () => {
  // [modo, periodo, freccia indietro, freccia avanti]
  for (const [modo, label, prev, next] of [
    ['settimana', '7 Dec - 13 Dec 2026', 'Previous week', 'Next week'],
    ['mese', 'December 2026', 'Previous month', 'Next month'],
    ['giorno', 'Thursday 10 December 2026', 'Previous day', 'Next day'],
    ['elenco', '10 Dec 2026 - 6 Jan 2027', 'Previous 28 days', 'Next 28 days'],
  ]) {
    it(`${modo}: «${label}», frecce e viste in inglese, senza parole italiane`, async () => {
      sample();
      await visit(at(`modo=${modo}`));
      assert.equal(period(), label);
      assert.equal(navLabel('prev'), prev);
      assert.equal(navLabel('next'), next);
      assert.equal(text(outlet.querySelector('.ag-nav .ag-today')), 'Today');
      assert.equal(outlet.querySelector('.ag-nav').getAttribute('aria-label'), 'Period shown');
      const modes = outlet.querySelector('nav.ag-modes');
      assert.equal(modes.getAttribute('aria-label'), 'Calendar layout');
      assert.deepEqual([...modes.querySelectorAll('.tab')].map(text), ['Week', 'Month', 'Day', 'List']);
      assert.deepEqual([...outlet.querySelectorAll('nav.ag-filter .tab')].map(text), ['All', 'Only mine']);
      assert.deepEqual(leftovers(outlet), []);
    });
  }

  it('la settimana: giorni, ore da toccare, eventi e legenda in inglese', async () => {
    sample();
    await visit(at('modo=settimana'));
    assert.deepEqual([...outlet.querySelectorAll('.ag-colhead')].map(text), ['Mon 7', 'Tue 8', 'Wed 9', 'Thu 10', 'Fri 11', 'Sat 12', 'Sun 13']);
    assert.equal(outlet.querySelector('a.ag-colhead').getAttribute('aria-label'), 'Monday 7 Dec');
    const slot = outlet.querySelector(`.ag-col[data-date="${TODAY}"] .ag-slot[data-hour="9"]`);
    assert.equal(slot.getAttribute('aria-label'), 'New event Thursday 10 Dec, 9:00-10:00');
    assert.equal(outlet.querySelector(`.ag-block[data-event="${ID.single}"]`).getAttribute('aria-label'), 'Calculus exam, 09:00-12:00, Bruno');
    assert.equal(outlet.querySelector(`.ag-block[data-event="${ID.team}"]`).getAttribute('aria-label'), 'Meeting with the mentor, 18:00-19:00, team event');
    assert.equal(outlet.querySelector(`.ag-bar[data-event="${ID.days}"]`).getAttribute('aria-label'), 'Trade fair, From 12 Dec to 14 Dec, team event');
    const legend = outlet.querySelector('.ag-legend');
    assert.equal(legend.getAttribute('aria-label'), 'Key');
    assert.deepEqual([...legend.querySelectorAll('li')].map(text), ['Team event', 'One person\'s event: the colour of their profile']);
    assert.equal(outlet.querySelector('.ag-band').getAttribute('aria-label'), 'All day');
    assert.deepEqual(leftovers(outlet), []);
  });

  it('il mese: giorni della settimana, «+N more» e link ai giorni in inglese', async () => {
    sample();
    await visit(at('modo=mese'));
    assert.deepEqual([...outlet.querySelectorAll('table.ag-month thead th')].map(text), ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    const cell = outlet.querySelector('td[data-date="2026-12-15"]');
    assert.equal(text(cell.querySelector('.ag-more')), '+2 more');
    assert.equal(cell.querySelector('.ag-more').getAttribute('aria-label'), '+2 more events on Tuesday 15 Dec');
    assert.equal(cell.querySelector('.ag-daynum').getAttribute('aria-label'), 'Tuesday 15 Dec');
    assert.deepEqual(leftovers(outlet), []);
  });

  it('con un solo evento in più dice «+1 more»', async () => {
    sample();
    store.applyItem(event(extraId(5), 'Call 5', { date: '2026-12-15', start: 780, end: 840, participants: [ME] }, { version: 2, deleted_at: '2026-12-09T10:00:00Z' }));
    await visit(at('modo=mese'));
    const more = outlet.querySelector('td[data-date="2026-12-15"] .ag-more');
    assert.equal(text(more), '+1 more');
    assert.equal(more.getAttribute('aria-label'), '+1 more event on Tuesday 15 Dec');
  });

  it('la finestra di un evento parla inglese: When, Participants, Place, Open, Edit', async () => {
    sample();
    await visit(at('modo=settimana'));
    outlet.querySelector(`.ag-block[data-event="${ID.single}"]`).click();
    const win = dialog();
    assert.deepEqual([...win.querySelectorAll('.ag-dialog-fields dt')].map(text), ['When', 'Participants', 'Place']);
    assert.equal(text(win.querySelector('.ag-dialog-fields dd')), 'Friday 11 Dec 2026, 09:00-12:00');
    assert.ok(byText(win, 'a', 'Open'));
    assert.ok(byText(win, 'a', 'Edit'));
    assert.deepEqual(leftovers(win), []);
  });

  it('un Elenco vuoto lontano da oggi lo dice in inglese', async () => {
    let body = await visit(at('modo=elenco&data=2027-03-01'));
    assert.match(body, /No events in this period\./);
    assert.deepEqual(leftovers(outlet), []);
    body = await visit(at('vista=miei&modo=elenco&data=2027-03-01'));
    assert.match(body, /You have no events in this period\./);
    assert.deepEqual(leftovers(outlet), []);
  });

  it('un advisor non ha ore da toccare né New event, e la pagina resta in inglese', async () => {
    store.setMembers(members().map((m) => (m.user_id === ME ? { ...m, role: 'advisor' } : m)));
    sample();
    await visit(at('modo=giorno'));
    assert.equal(outlet.querySelector('.ag-slot'), null);
    assert.equal(byText(outlet, '.page-actions a', 'New event'), null);
    assert.deepEqual(leftovers(outlet), []);
  });
});
