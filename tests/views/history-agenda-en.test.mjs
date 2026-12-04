import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { useLanguage } from '../setup/language.mjs';
import { setupDom, text } from '../setup/dom.mjs';
import { italianWords } from '../setup/italian.mjs';
import { EVENT_IDS, ME, OTHER, members, revision } from '../setup/fixtures.mjs';

// On a device in English: the site language is decided when it loads, so the modules are imported after the choice.
useLanguage('en');
setupDom();
const { api } = await import('../../assets/js/lib/api.js');
const store = await import('../../assets/js/store.js');
const history = await import('../../assets/js/views/history.js');

const original = { ...api };
const ev = (over) => revision({ item_id: EVENT_IDS.team, kind: 'event', title: 'Mentor meeting', status: null, ...over });

beforeEach(() => {
  store.resetStore();
  store.state.user = { id: ME };
  store.setMembers(members());
});

afterEach(() => Object.assign(api, original));

describe('storico di un evento in inglese', () => {
  const casi = [
    [['date'], 'Changed: day'],
    [['start', 'end'], 'Changed: start, end'],
    [['end_date', 'participants', 'place', 'details'], 'Changed: last day, participants, place, details'],
  ];
  for (const [changed, atteso] of casi) {
    it(`il riassunto nomina i campi in inglese: ${changed.join(', ')}`, () => {
      assert.equal(history.revisionSummary(ev({ op: 'update', changed })), atteso);
    });
  }

  it('il confronto mostra giorno, orari e persone in inglese, con la fine del giorno a 24:00', async () => {
    api.itemHistory = async () => [
      ev({ id: 1, version: 1, op: 'create', data: { date: '2026-12-09', start: 1080, end: 1140, participants: [ME, OTHER] } }),
      ev({ id: 2, version: 2, op: 'update', author_id: OTHER, data: { date: '2026-12-10', start: 1080, end: 1440, participants: [ME] }, changed: ['date', 'end', 'participants'] }),
    ];
    const outlet = document.createElement('main');
    await history.diffView(outlet, { id: EVENT_IDS.team, to: '2' });
    const body = text(outlet);
    assert.match(body, /Day/);
    assert.match(body, /9 Dec 2026 → 10 Dec 2026/);
    assert.match(body, /19:00 → 24:00/);
    assert.match(body, /− Bruno/);
    assert.deepEqual(italianWords(body), []);
  });
});
