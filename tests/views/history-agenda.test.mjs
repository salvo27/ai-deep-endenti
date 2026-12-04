import { describe, it, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom, text } from '../setup/dom.mjs';
import { EVENT_IDS, ME, OTHER, members, revision } from '../setup/fixtures.mjs';

// The history of an agenda event: the summary of a version names the fields as the editor does, and the comparison of
// two versions shows days, times and people in words, never minutes or ids. The kind filter of the log lists events.

let api;
let store;
let history;
let original;

before(async () => {
  setupDom();
  ({ api } = await import('../../assets/js/lib/api.js'));
  store = await import('../../assets/js/store.js');
  history = await import('../../assets/js/views/history.js');
  original = { ...api };
});

beforeEach(() => {
  store.resetStore();
  store.state.user = { id: ME };
  store.setMembers(members());
});

afterEach(() => Object.assign(api, original));

const ev = (over) => revision({ item_id: EVENT_IDS.team, kind: 'event', title: 'Riunione con il mentor', status: null, ...over });

const changes = async (before, after) => {
  api.itemHistory = async () => [
    ev({ id: 1, version: 1, op: 'create', data: before }),
    ev({ id: 2, version: 2, op: 'update', author_id: OTHER, data: after, changed: Object.keys({ ...before, ...after }) }),
  ];
  const outlet = document.createElement('main');
  await history.diffView(outlet, { id: EVENT_IDS.team, to: '2' });
  // Each change by the name of its field, without its tag («modificato», «aggiunto», «rimosso»).
  return Object.fromEntries([...outlet.querySelectorAll('.change')].map((el) => [text(el.querySelector('h3')).replace(text(el.querySelector('.change-tag')), ''), el]));
};

describe('storico di un evento: il riassunto di una versione', () => {
  const casi = [
    [['date'], 'Modificati: giorno'],
    [['start', 'end'], 'Modificati: inizio, fine'],
    [['end_date'], 'Modificati: ultimo giorno'],
    [['participants', 'place', 'details'], 'Modificati: partecipanti, luogo, dettagli'],
    [['title'], 'Modificati: nome dell\'evento'],
  ];
  for (const [changed, atteso] of casi) {
    it(`nomina i campi cambiati come l'editor: ${changed.join(', ')}`, () => {
      assert.equal(history.revisionSummary(ev({ op: 'update', changed })), atteso);
    });
  }

  it('creazione, annullamento e ripristino hanno le frasi di ogni scheda', () => {
    assert.equal(history.revisionSummary(ev({ op: 'create' })), 'Prima versione');
    assert.equal(history.revisionSummary(ev({ op: 'delete' })), 'Spostato nel cestino');
    assert.equal(history.revisionSummary(ev({ op: 'restore' })), 'Ripristinato dal cestino');
  });
});

describe('storico di un evento: il confronto tra due versioni', () => {
  it('mostra il giorno come data, gli orari come ore e le persone per nome', async () => {
    const shown = await changes(
      { date: '2026-12-09', start: 1080, end: 1140, participants: [ME, OTHER] },
      { date: '2026-12-10', start: 1080, end: 1200, participants: [ME] },
    );
    assert.deepEqual(Object.keys(shown).sort(), ['Fine', 'Giorno', 'Partecipanti']);
    assert.match(text(shown.Giorno), /9 dic 2026 → 10 dic 2026/);
    assert.match(text(shown.Fine), /19:00 → 20:00/);
    assert.match(text(shown.Partecipanti), /− Bruno/);
  });

  // The edges of the day: midnight at the start is "00:00", the end of the day is "24:00", never "00:00" again.
  const orari = [
    [0, 15, '00:00', '00:15'],
    [1425, 1440, '23:45', '24:00'],
    [600, 1440, '10:00', '24:00'],
  ];
  for (const [start, end, inizio, fine] of orari) {
    it(`un evento dalle ${inizio} alle ${fine} si legge in ore, non in minuti`, async () => {
      const shown = await changes({ date: '2026-12-10', start: 480, end: 540, participants: [ME] }, { date: '2026-12-10', start, end, participants: [ME] });
      assert.equal(text(shown.Inizio), `Iniziomodificato08:00 → ${inizio}`);
      assert.equal(text(shown.Fine), `Finemodificato09:00 → ${fine}`);
    });
  }

  it('un evento che diventa di più giorni mostra l\'ultimo giorno come data', async () => {
    const shown = await changes(
      { date: '2026-12-11', start: 600, end: 660, participants: [ME] },
      { date: '2026-12-11', end_date: '2026-12-13', participants: [ME] },
    );
    assert.equal(text(shown['Ultimo giorno']), 'Ultimo giornoaggiunto13 dic 2026');
    assert.equal(text(shown.Inizio), 'Iniziorimosso10:00');
    assert.equal(text(shown.Fine), 'Finerimosso11:00');
  });
});

describe('registro delle modifiche: il filtro per tipo', () => {
  it('elenca gli eventi', () => {
    const outlet = document.createElement('main');
    api.listRevisions = async () => [];
    history.logView(outlet, {}, new URLSearchParams('tipo=event'));
    const option = [...outlet.querySelectorAll('select option')].find((o) => o.value === 'event');
    assert.ok(option, 'manca la voce degli eventi');
    assert.equal(option.textContent, 'Evento');
    assert.equal(option.selected, true);
  });
});
