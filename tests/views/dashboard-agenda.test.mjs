import { describe, it, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom, flush, text } from '../setup/dom.mjs';
import { EVENT_IDS, IDS, ME, OTHER, PROJECT, boardItems, eventItems, members, revision } from '../setup/fixtures.mjs';

// The news since the last visit on the dashboard follow the rule of the bell for events: only what the people taking
// part would hear about (created, moved, cancelled, restored), and only for them.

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
  store.setProject({ id: PROJECT, name: 'Alfa', role: 'admin' });
  store.setMembers(members());
  boardItems().forEach((i) => store.applyItem(i));
  eventItems({ monday: '2026-12-07' }).forEach((e) => store.applyItem(e));
  localStorage.clear();
  outlet = document.createElement('main');
  await router.startRouter(outlet, { fallback: app.notFoundView });
});

afterEach(() => {
  router.stopRouter();
  Object.assign(api, original);
});

const event = (over) => revision({ kind: 'event', item_id: EVENT_IDS.team, title: 'Riunione con il mentor', status: null, author_id: OTHER, ...over });
const shownLinks = () => [...outlet.querySelectorAll('.log .log-entry a.version')].map((a) => a.getAttribute('href'));

describe('novità dall\'ultima visita con gli eventi', () => {
  it('un evento compare solo per chi partecipa e solo quando nasce, si sposta, si annulla o torna', async () => {
    store.writeProjectLocal('lastSeen', '2026-12-01T09:00:00Z');
    api.listRevisions = async () => [
      event({ id: 10, version: 1, op: 'create' }),
      event({ id: 11, version: 2, op: 'update', changed: ['date'] }),
      event({ id: 12, version: 3, op: 'update', changed: ['place', 'details'] }),
      event({ id: 13, version: 4, op: 'update', changed: ['participants'] }),
      event({ id: 14, version: 5, op: 'delete' }),
      event({ id: 15, version: 6, op: 'restore' }),
      event({ id: 16, version: 1, op: 'create', item_id: EVENT_IDS.single, title: 'Esame di Analisi' }),
      event({ id: 17, version: 7, op: 'update', changed: ['title'], author_id: ME }),
      revision({ id: 18, version: 2, op: 'update', changed: ['pitch'], author_id: OTHER, item_id: IDS.idea }),
    ];
    await router.render('#/');
    await flush(5);
    const team = (version) => `#/diff/${EVENT_IDS.team}/${version}`;
    assert.deepEqual(shownLinks(), [team(1), team(2), team(5), team(6), `#/diff/${IDS.idea}/2`]);
    assert.doesNotMatch(text(outlet.querySelector('.log')), /Esame di Analisi/);
  });

  // The revisions from the newest, as the database gives them: pages of `limit` rows older than `beforeId`.
  function history(rows) {
    const calls = [];
    api.listRevisions = async ({ beforeId, limit, sinceIso }) => {
      calls.push({ beforeId, limit, sinceIso });
      return rows.filter((r) => beforeId === undefined || r.id < beforeId).slice(0, limit);
    };
    return calls;
  }
  const quiet = (id) => event({ id, version: 1, op: 'create', item_id: EVENT_IDS.single, title: 'Esame di Analisi' });
  const news = (id, over) => revision({ id, version: id, op: 'update', changed: ['pitch'], author_id: OTHER, item_id: IDS.idea, ...over });
  const mine = (id) => news(id, { author_id: ME });
  // Rows numbered from the newest down: `makers` say what each one is.
  const rows = (...makers) => makers.map((make, i) => make(1000 - i));
  const times = (n, make) => Array.from({ length: n }, () => make);

  for (const [label, makers, shown, pages] of [
    ['la prima pagina ha 15 novità', times(20, news), 15, 1],
    ['la prima pagina ha 14 novità e un evento che non riguarda chi legge', [...times(14, news), quiet, ...times(5, news)], 15, 2],
    ['la prima pagina ha solo eventi che non riguardano chi legge, poi una novità', [...times(15, quiet), news], 1, 2],
    ['la prima pagina ha solo le proprie modifiche, poi una novità', [...times(15, mine), news], 1, 2],
    ['le revisioni dall\'ultima visita sono 14, tutte di eventi che non riguardano chi legge', times(14, quiet), 0, 1],
    ['le revisioni dall\'ultima visita sono 15, tutte di eventi che non riguardano chi legge', times(15, quiet), 0, 2],
    ['gli eventi che non riguardano chi legge sono 200', times(200, quiet), 0, 5],
  ]) {
    it(`quando ${label} si mostrano ${shown} novità chiedendo ${pages} ${pages === 1 ? 'pagina' : 'pagine'}`, async () => {
      store.writeProjectLocal('lastSeen', '2026-12-01T09:00:00Z');
      const calls = history(rows(...makers));
      await router.render('#/');
      await flush(10);
      assert.equal(outlet.querySelectorAll('.log .log-entry').length, shown);
      assert.equal(calls.length, pages);
      assert.deepEqual(calls.map((c) => c.sinceIso), times(pages, '2026-12-01T09:00:00Z'), 'sempre dall\'ultima visita');
      calls.slice(1).forEach((call, i) => assert.equal(call.beforeId, calls[i].beforeId === undefined ? 1000 - 14 : calls[i].beforeId - 15, 'ogni pagina riparte da dopo l\'ultima riga letta'));
      if (!shown) assert.match(text(outlet), /Nessuna novità dagli altri dalla tua ultima visita\./);
    });
  }

  it('alla prima visita le ultime modifiche non sono nascoste dagli eventi che non riguardano chi legge', async () => {
    const calls = history(rows(...times(15, quiet), mine, news));
    // The router opened the dashboard once already, at its start: that visit is forgotten.
    localStorage.clear();
    await router.render('#/');
    await flush(10);
    assert.equal(outlet.querySelectorAll('.log .log-entry').length, 2, 'anche le proprie, come prima');
    assert.equal(calls.length, 2);
    assert.equal(calls[0].sinceIso, undefined);
  });

  it('se restano solo eventi che non riguardano chi legge, non c\'è nessuna novità', async () => {
    store.writeProjectLocal('lastSeen', '2026-12-01T09:00:00Z');
    api.listRevisions = async () => [event({ id: 20, op: 'create', item_id: EVENT_IDS.single, title: 'Esame di Analisi' })];
    await router.render('#/');
    await flush(5);
    assert.match(text(outlet), /Nessuna novità dagli altri dalla tua ultima visita\./);
  });
});
