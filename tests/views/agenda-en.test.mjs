import { describe, it, before, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { useLanguage } from '../setup/language.mjs';
import { setupDom, flush, text, byText } from '../setup/dom.mjs';
import { italianWords } from '../setup/italian.mjs';
import { ADVISOR, ME, OTHER, PROJECT, item, members } from '../setup/fixtures.mjs';

// Su un dispositivo in inglese: la lingua si decide quando il sito si carica, per questo i moduli arrivano dopo la scelta.
useLanguage('en');

let api;
let store;
let router;
let app;
let original;
let outlet;

// Thursday 10 December 2026 at 10:00 in Italy (09:00 UTC). The list is the Elenco view; the others are in
// agenda-calendar-en.test.mjs.
const NOW = new Date(Date.UTC(2026, 11, 10, 9, 0, 0));
const TODAY = '2026-12-10';
const TAB = '#/squadra/agenda';
const AGENDA = '#/squadra/agenda?modo=elenco';
const MINE = '#/squadra/agenda?vista=miei&modo=elenco';
const GONE = '00000000-0000-4000-8000-0000000000ff';
const ID = {
  team: 'e0000000-0000-4000-8000-000000000001',
  single: 'e0000000-0000-4000-8000-000000000002',
  days: 'e0000000-0000-4000-8000-000000000003',
  gone: 'e0000000-0000-4000-8000-000000000004',
};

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
  outlet = document.createElement('main');
  document.body.append(outlet);
  await router.startRouter(outlet, { fallback: app.notFoundView });
});

afterEach(() => {
  router.stopRouter();
  Object.assign(api, original);
  outlet.remove();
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
    event(ID.gone, 'Call with a former member', { date: '2026-12-15', participants: [GONE] }),
  ].forEach((row) => store.applyItem(row));
}

// Everything read on the page, in the text and in the attributes screen readers use.
function leftovers(root) {
  const attributes = [...root.querySelectorAll('[aria-label],[title],[placeholder]')].flatMap((el) =>
    ['aria-label', 'title', 'placeholder'].map((name) => el.getAttribute(name)).filter(Boolean),
  );
  return italianWords([root.textContent, ...attributes].join(' '));
}
const dayTitles = () => [...outlet.querySelectorAll('.ag-day h2')].map(text);
const whenOf = (id) => [...outlet.querySelectorAll('.ag-event')].filter((el) => el.querySelector(`a[href="#/elemento/${id}"]`)).map((el) => text(el.querySelector('.ag-when')));

describe('agenda in inglese', () => {
  it('la scheda si chiama Calendar, prima di Availability, con indirizzo invariato', async () => {
    await visit(TAB);
    const tabs = [...outlet.querySelectorAll('.tabs:not(.subtabs) .tab')];
    assert.deepEqual(tabs.map(text), ['Team Canvas', 'Equity split', 'Calendar', 'Availability', 'Hours worked']);
    assert.equal(tabs[2].getAttribute('href'), '#/squadra/agenda');
    assert.equal(text(outlet.querySelector('.tabs:not(.subtabs) .is-active')), 'Calendar');
  });

  it('giorni, orari, luoghi, partecipanti e pulsanti sono in inglese, senza parole italiane', async () => {
    sample();
    const body = await visit(AGENDA);
    assert.deepEqual(dayTitles(), ['Today', 'Tomorrow', 'Saturday 12 Dec', 'Sunday 13 Dec', 'Monday 14 Dec', 'Tuesday 15 Dec']);
    assert.match(body, /The project's events\. Everyone sees them, advisors included, and they stay in the history even when cancelled\./);
    assert.equal(text(outlet.querySelector('.ag-period')), '10 Dec 2026 - 6 Jan 2027');
    assert.equal(byText(outlet, '.tab-body a', 'private').getAttribute('href'), '#/squadra/disponibilita?vista=miei');
    assert.match(body, /For private things, just mark the hour in your busy hours/);
    assert.deepEqual(whenOf(ID.team), ['18:00-19:00']);
    assert.deepEqual(whenOf(ID.days), ['From 12 Dec to 14 Dec', 'From 12 Dec to 14 Dec', 'From 12 Dec to 14 Dec']);
    assert.deepEqual(whenOf(ID.gone), ['All day']);
    assert.match(body, /Former member · Call with a former member/);
    assert.equal(outlet.querySelector('.ag-team .ag-people').getAttribute('aria-label'), 'Participants');
    assert.deepEqual([...outlet.querySelectorAll('.ag-place')].map(text), ['Place: https://meet.example.com/north', 'Place: Room 3']);
    assert.equal(byText(outlet, '.page-actions a', 'New event').getAttribute('href'), '#/nuovo/event');
    const nav = outlet.querySelector('nav.ag-filter');
    assert.equal(nav.getAttribute('aria-label'), 'View');
    assert.deepEqual([...nav.querySelectorAll('.tab')].map(text), ['All', 'Only mine']);
    assert.deepEqual(leftovers(outlet), []);
  });

  it('«Solo i miei» e le pagine vuote parlano inglese', async () => {
    sample();
    await visit(MINE);
    assert.equal(text(outlet.querySelector('nav.ag-filter .is-active')), 'Only mine');
    assert.deepEqual(dayTitles(), ['Today', 'Saturday 12 Dec', 'Sunday 13 Dec', 'Monday 14 Dec']);
    assert.deepEqual(leftovers(outlet), []);

    store.resetStore();
    store.state.user = { id: ME };
    store.setMembers(members());
    let body = await visit(AGENDA);
    assert.match(body, /No events in the next 28 days\./);
    assert.deepEqual(leftovers(outlet), []);
    body = await visit(MINE);
    assert.match(body, /You have no events in the next 28 days\./);
    assert.deepEqual(leftovers(outlet), []);
  });

  it('un advisor non vede New event', async () => {
    store.setMembers(members().map((m) => (m.user_id === ME ? { ...m, role: 'advisor' } : m)));
    sample();
    await visit(AGENDA);
    assert.equal(byText(outlet, '.page-actions a', 'New event'), null);
    assert.equal(dayTitles().length, 6);
  });

  for (const [zone, shown] of [
    ['Europe/Rome', false],
    ['America/New_York', true],
  ]) {
    it(`con il fuso ${zone} la nota sull ora italiana ${shown ? 'compare' : 'non compare'} in inglese`, async () => {
      const tz = process.env.TZ;
      process.env.TZ = zone;
      try {
        const body = await visit(AGENDA);
        assert.equal(/Times are in Italian time\./.test(body), shown);
        assert.deepEqual(leftovers(outlet), []);
      } finally {
        if (tz === undefined) delete process.env.TZ;
        else process.env.TZ = tz;
      }
    });
  }
});
