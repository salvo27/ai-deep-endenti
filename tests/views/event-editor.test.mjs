import { describe, it, before, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom, flush, text, byText, typeInto } from '../setup/dom.mjs';
import { ADVISOR, EVENT_IDS, IDS, ME, OTHER, PROJECT, PROJECT2, XSS, boardItems, eventItems, item, members, shiftDay } from '../setup/fixtures.mjs';

// Events of the shared agenda: the editor (#/nuovo/event, #/modifica/<id>), the page of an event (#/elemento/<id>),
// the shared rule of "Chi deve esserci" and the merge of two saves that change the same event at once.
// The events of the fixtures are in the week of Monday 7 December 2026: Wednesday 9 at 18:00-19:00 for Anna and Bruno,
// Thursday 10 at 9:00-12:00 for Bruno, from Friday 11 to Sunday 13 all day for Anna and Chiara.

let api;
let store;
let router;
let app;
let editor;
let merge;
let who;
let calendar;
let editorEvent;
let original;
let outlet;

const MONDAY = '2026-12-07';
const DAY = '2026-12-10';
const NEW_ID = 'e0000000-0000-4000-8000-0000000000aa';
const GONE = '00000000-0000-4000-8000-0000000000ff';
// "Chi deve esserci" is remembered on this device for each project, under the key of the availability page.
const CHOICE_KEY = (project = PROJECT) => `bdp:disponibilita-chi:${project}:${ME}`;
const cleanups = [];

before(async () => {
  setupDom();
  ({ api } = await import('../../assets/js/lib/api.js'));
  store = await import('../../assets/js/store.js');
  router = await import('../../assets/js/router.js');
  app = await import('../../assets/js/app.js');
  editor = await import('../../assets/js/views/editor.js');
  merge = await import('../../assets/js/views/merge.js');
  who = await import('../../assets/js/views/who-counts.js');
  calendar = await import('../../assets/js/calendar.js');
  editorEvent = await import('../../assets/js/views/event.js');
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
  eventItems({ monday: MONDAY }).forEach((i) => store.applyItem(i));
  localStorage.clear();
  api.listComments = async () => [];
  document.body.querySelectorAll('dialog, .toasts').forEach((d) => d.remove());
  outlet = document.createElement('main');
  await router.startRouter(outlet, { fallback: app.notFoundView });
});

afterEach(() => {
  while (cleanups.length) cleanups.pop()?.();
  router.stopRouter();
  Object.assign(api, original);
  router.setLeaveGuard(null);
  delete window.__xss;
  history.replaceState(null, '', '#/');
});

function open(params, query = '') {
  const host = document.createElement('main');
  cleanups.push(editor.editorView(host, params, new URLSearchParams(query)));
  return host;
}

async function visit(hash) {
  await router.render(hash);
  await flush(5);
  return text(outlet);
}

const dialog = () => document.querySelector('dialog');
const toasts = () => text(document.querySelector('.toasts'));
const snap = (i) => ({ title: i.title, status: i.status, idea_id: i.idea_id, data: structuredClone(i.data) });
const query = (params) => new URLSearchParams(params);
const fieldOf = (root, label) => [...root.querySelectorAll('.form-grid .field')].find((f) => text(f.querySelector('.field-label')) === label);
const control = (root, label, selector = 'input, select, textarea') => fieldOf(root, label).querySelector(selector);
const boxes = (root) => [...fieldOf(root, 'Partecipanti').querySelectorAll('label.check')];
const box = (root, name) => boxes(root).find((label) => text(label) === name).querySelector('input');
const extraPeople = (count) =>
  Array.from({ length: count }, (_, i) => ({
    user_id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
    display_name: `Persona ${i + 1}`,
    role: 'member',
    color: '#4f5bd5',
  }));

function tick(input, checked) {
  input.checked = checked;
  input.dispatchEvent(new window.Event('change'));
}

// Fills the form of a new event: a title, then the given values. Times are minutes as text, as the selects give them.
function fill(root, { title = 'Riunione', date, start, end, end_date: endDate, place, details } = {}) {
  typeInto(root.querySelector('.input-title'), title);
  if (date !== undefined) typeInto(control(root, 'Giorno'), date);
  if (start !== undefined) typeInto(control(root, 'Inizio'), start);
  if (end !== undefined) typeInto(control(root, 'Fine'), end);
  if (endDate !== undefined) typeInto(control(root, 'Ultimo giorno'), endDate);
  if (place !== undefined) typeInto(control(root, 'Luogo'), place);
  if (details !== undefined) typeInto(control(root, 'Dettagli'), details);
}

describe('chi deve esserci: una sola regola per la disponibilità e per i nuovi eventi', () => {
  const CASES = [
    ['senza nessuna scelta salvata contano admin e membri, non gli advisor', null, [ME, OTHER]],
    ['un advisor scelto conta', { on: [ADVISOR], off: [] }, [ME, OTHER, ADVISOR]],
    ['un membro tolto non conta', { on: [], off: [OTHER] }, [ME]],
    ['un advisor scelto e un admin tolto', { on: [ADVISOR], off: [ME] }, [OTHER, ADVISOR]],
    ['gli id non validi si ignorano', { on: ['nope', 42, null], off: ['x'] }, [ME, OTHER]],
    ['un valore illeggibile vale come nessuna scelta', 'rotto', [ME, OTHER]],
    ['elenchi che non sono elenchi valgono come vuoti', { on: ADVISOR, off: OTHER }, [ME, OTHER]],
  ];
  for (const [name, saved, expected] of CASES) {
    it(name, () => {
      if (saved !== null) localStorage.setItem(CHOICE_KEY(), JSON.stringify(saved));
      assert.deepEqual(who.chosenMemberIds(), expected);
    });
  }

  it('la scelta letta tiene solo id validi, in due elenchi', () => {
    localStorage.setItem(CHOICE_KEY(), JSON.stringify({ on: [ADVISOR, 'x'], off: [7, OTHER] }));
    assert.deepEqual(who.loadChoice(), { on: [ADVISOR], off: [OTHER] });
  });

  const ROLES = [
    ['admin', { on: [], off: [] }, true],
    ['member', { on: [], off: [] }, true],
    ['advisor', { on: [], off: [] }, false],
    ['advisor', { on: [ADVISOR], off: [] }, true],
    ['member', { on: [], off: [ADVISOR] }, false],
    ['admin', { on: [ADVISOR], off: [ADVISOR] }, true],
  ];
  for (const [role, choice, expected] of ROLES) {
    it(`con ruolo ${role} e scelta ${JSON.stringify(choice).replaceAll(ADVISOR, 'lui')} conta: ${expected}`, () => {
      assert.equal(who.isChosen({ user_id: ADVISOR, role }, choice), expected);
    });
  }

  it('la scelta salvata vale solo nel progetto in cui è stata fatta', () => {
    localStorage.setItem(CHOICE_KEY(PROJECT2), JSON.stringify({ on: [ADVISOR], off: [ME] }));
    assert.deepEqual(who.chosenMemberIds(), [ME, OTHER]);
  });

  it('salvare la scelta la scrive dove la legge la pagina della disponibilità', () => {
    who.saveChoice({ on: [ADVISOR], off: [] });
    assert.deepEqual(JSON.parse(localStorage.getItem(CHOICE_KEY())), { on: [ADVISOR], off: [] });
    assert.deepEqual(who.chosenMemberIds(), [ME, OTHER, ADVISOR]);
  });

  it('chi non è più nel progetto non conta, anche se era scelto', () => {
    localStorage.setItem(CHOICE_KEY(), JSON.stringify({ on: [GONE], off: [] }));
    assert.deepEqual(who.chosenMemberIds(), [ME, OTHER]);
  });
});

describe('nuovo evento: i valori iniziali dal link', () => {
  it('senza parametri è oggi, tutto il giorno, con chi lo crea, senza idea né stato', () => {
    const snapshot = editor.initialSnapshot('event', query({}));
    assert.deepEqual(snapshot, { title: '', status: null, idea_id: null, data: { date: calendar.romeNow().date, participants: [ME] } });
  });

  it('un idea nel link non lega l evento a nessuna idea', () => {
    assert.equal(editor.initialSnapshot('event', query({ idea: IDS.idea })).idea_id, null);
  });

  const DATES = [
    ['2026-12-10', DAY],
    ['2028-02-29', '2028-02-29'],
    ['2026-02-29', null],
    ['2026-02-31', null],
    ['2026-13-01', null],
    ['10/12/2026', null],
    ['2026-12-1', null],
    ['', null],
    ['oggi', null],
  ];
  for (const [value, expected] of DATES) {
    it(`data=${JSON.stringify(value)} dà ${expected ?? 'oggi'}`, () => {
      assert.equal(editor.initialSnapshot('event', query({ data: value })).data.date, expected ?? calendar.romeNow().date);
    });
  }

  // [fuso del dispositivo, istante, giorno in Italia]: the agenda's "today" is Italy's, so is the day of a new event.
  for (const [zone, instant, expected] of [
    ['America/New_York', '2026-12-06T01:30:00Z', '2026-12-06'],
    ['Pacific/Auckland', '2026-12-05T12:30:00Z', '2026-12-05'],
    ['Europe/Rome', '2026-12-05T22:59:00Z', '2026-12-05'],
    ['Europe/Rome', '2026-12-05T23:00:00Z', '2026-12-06'],
  ]) {
    it(`senza data, con il dispositivo nel fuso ${zone} alle ${instant} il giorno è quello italiano: ${expected}`, () => {
      const tz = process.env.TZ;
      process.env.TZ = zone;
      mock.timers.enable({ apis: ['Date'], now: new Date(instant) });
      try {
        assert.equal(editor.initialSnapshot('event', query({})).data.date, expected);
        assert.equal(editor.initialSnapshot('event', query({ data: 'ieri' })).data.date, expected);
      } finally {
        mock.timers.reset();
        if (tz === undefined) delete process.env.TZ;
        else process.env.TZ = tz;
      }
    });
  }

  const HOURS = [
    ['18', '19', [1080, 1140]],
    ['0', '1', [0, 60]],
    ['23', '24', [1380, 1440]],
    ['0', '24', [0, 1440]],
    ['8', '22', [480, 1320]],
    ['09', '10', [540, 600]],
    ['9', '9', null],
    ['19', '18', null],
    ['24', '24', null],
    ['-1', '2', null],
    ['23', '25', null],
    ['9.5', '10', null],
    ['9', '10.5', null],
    ['1e1', '12', null],
    ['x', '10', null],
    ['', '10', null],
    ['10', '', null],
    ['10', null, null],
    [null, '10', null],
    ['100', '200', null],
  ];
  // The agenda calendar writes quarters of an hour, "9:15" or "24:00"; whole hours stay valid, also mixed with them.
  const CLOCKS = [
    ['9:15', '10:45', [555, 645]],
    ['09:15', '10:00', [555, 600]],
    ['0:00', '0:15', [0, 15]],
    ['00:00', '24:00', [0, 1440]],
    ['23:45', '24:00', [1425, 1440]],
    ['9', '10:30', [540, 630]],
    ['9:30', '11', [570, 660]],
    ['23:00', '24', [1380, 1440]],
    ['9:10', '10:00', null],
    ['9:00', '10:10', null],
    ['9:00', '23:60', null],
    ['9:60', '11:00', null],
    ['9:00', '9:75', null],
    ['22:00', '25:00', null],
    ['23:00', '24:15', null],
    ['24:00', '24:15', null],
    ['9:5', '10:00', null],
    ['9:015', '10:00', null],
    ['009:15', '10:00', null],
    [' 9:15', '10:00', null],
    ['9:15 ', '10:00', null],
    ['9.15', '10:00', null],
    ['9h15', '10:00', null],
    ['9:15:00', '10:00', null],
    ['-0:15', '1:00', null],
    [':15', '1:00', null],
    ['10:30', '10:30', null],
    ['10:30', '10:15', null],
    ['10:15', '10', null],
    ['24', '24:00', null],
    ['24:00', '24:00', null],
  ];
  for (const [from, to, expected] of [...HOURS, ...CLOCKS]) {
    it(`dalle=${from} e alle=${to} ${expected ? `danno ${expected.join('-')} minuti` : 'si ignorano: tutto il giorno'}`, () => {
      const params = {};
      if (from !== null) params.dalle = from;
      if (to !== null) params.alle = to;
      const { data } = editor.initialSnapshot('event', query({ data: DAY, ...params }));
      if (expected) {
        assert.equal(data.start, expected[0]);
        assert.equal(data.end, expected[1]);
      } else {
        assert.equal('start' in data || 'end' in data, false);
      }
    });
  }

  it('ogni quarto d ora che il calendario scrive nel link si rilegge uguale, da 0:00 a 24:00', () => {
    for (let start = 0; start < 1440; start += 15) {
      for (const end of [start + 15, Math.min(start + 60, 1440)]) {
        const params = { data: DAY, dalle: calendar.clockParam(start), alle: calendar.clockParam(end) };
        const { data } = editor.initialSnapshot('event', query(params));
        assert.deepEqual([data.start, data.end], [start, end], `${params.dalle}-${params.alle}`);
      }
    }
  });

  it('chi=disponibilita prende chi deve esserci su questo dispositivo: senza scelta admin e membri, non gli advisor', () => {
    assert.deepEqual(editor.initialSnapshot('event', query({ chi: 'disponibilita' })).data.participants, [ME, OTHER]);
  });

  it('chi=disponibilita segue la scelta salvata, advisor compresi se scelti', () => {
    localStorage.setItem(CHOICE_KEY(), JSON.stringify({ on: [ADVISOR], off: [ME] }));
    assert.deepEqual(editor.initialSnapshot('event', query({ chi: 'disponibilita' })).data.participants, [OTHER, ADVISOR]);
  });

  it('chi=disponibilita con nessuno scelto lascia i partecipanti da scegliere', () => {
    localStorage.setItem(CHOICE_KEY(), JSON.stringify({ on: [], off: [ME, OTHER] }));
    assert.deepEqual(editor.initialSnapshot('event', query({ chi: 'disponibilita' })).data.participants, []);
  });

  const WHO = [['altro'], [OTHER], [''], ['DISPONIBILITA']];
  for (const [value] of WHO) {
    it(`chi=${value === OTHER ? '<id di una persona>' : JSON.stringify(value)} non vale: partecipa solo chi crea`, () => {
      assert.deepEqual(editor.initialSnapshot('event', query({ chi: value })).data.participants, [ME]);
    });
  }

  it('nessun id dal link entra tra i partecipanti', () => {
    const { data } = editor.initialSnapshot('event', query({ participants: OTHER, partecipanti: ADVISOR, chi: OTHER }));
    assert.deepEqual(data.participants, [ME]);
  });

  it('il link completo di «Fissa qui» dà giorno, orari e persone scelte', () => {
    const snapshot = editor.initialSnapshot('event', query({ data: DAY, dalle: '18', alle: '20', chi: 'disponibilita' }));
    assert.deepEqual(snapshot.data, { date: DAY, start: 1080, end: 1200, participants: [ME, OTHER] });
  });
});

describe('modulo di un nuovo evento', () => {
  it('ha il titolo della pagina, il nome dell evento e la nota fissa su chi lo vede', () => {
    const page = open({ kind: 'event' });
    assert.equal(text(page.querySelector('h1')), 'Nuovo: Evento');
    assert.ok(byText(page, '.form-top .field-label', 'Nome dell\'evento'));
    const note = page.querySelector('.form-top .event-note');
    assert.equal(
      text(note),
      'Lo vedono tutti, advisor compresi, e resta nello storico anche se lo annulli. Per le cose private segna solo l\'ora in «I miei impegni».',
    );
    assert.equal(page.querySelector('.input-title').getAttribute('aria-describedby'), note.id);
  });

  it('le altre schede non hanno la nota degli eventi', () => {
    assert.equal(open({ kind: 'idea' }).querySelector('.event-note'), null);
  });

  it('ha i campi nell ordine dell evento', () => {
    const page = open({ kind: 'event' });
    assert.deepEqual(
      [...page.querySelectorAll('.form-grid .field-label')].map((l) => text(l)),
      ['Giorno', 'Inizio', 'Fine', 'Ultimo giorno', 'Partecipanti', 'Luogo', 'Dettagli'],
    );
  });

  it('inizio e fine si scelgono ogni 15 minuti da 00:00 a 24:00, oppure si lasciano vuoti', () => {
    const page = open({ kind: 'event' });
    for (const label of ['Inizio', 'Fine']) {
      const options = [...control(page, label).querySelectorAll('option')];
      assert.equal(options.length, 98, label);
      assert.deepEqual([options[0].value, text(options[0])], ['', '-']);
      assert.deepEqual([options[1].value, text(options[1])], ['0', '00:00']);
      assert.deepEqual([options[2].value, text(options[2])], ['15', '00:15']);
      assert.deepEqual([options[73].value, text(options[73])], ['1080', '18:00']);
      assert.deepEqual([options[96].value, text(options[96])], ['1425', '23:45']);
      assert.deepEqual([options[97].value, text(options[97])], ['1440', '24:00']);
      assert.ok(options.slice(1).every((o, i) => Number(o.value) === i * 15));
    }
  });

  const TIME_VALUES = [
    [1080, '1080'],
    [0, '0'],
    [1440, '1440'],
    [undefined, ''],
    [1000, ''],
    ['1080', ''],
    [1080.5, ''],
  ];
  for (const [stored, shown] of TIME_VALUES) {
    it(`un orario salvato come ${JSON.stringify(stored)} mostra la scelta ${JSON.stringify(shown)}`, () => {
      const select = editor.fieldControl({ key: 'start', type: 'time' }, { data: { start: stored } }, () => {});
      assert.equal(select.value, shown);
    });
  }

  it('senza orari nel link inizio e fine sono vuoti: un evento di tutto il giorno', () => {
    const page = open({ kind: 'event' });
    assert.equal(control(page, 'Inizio').value, '');
    assert.equal(control(page, 'Fine').value, '');
    assert.equal(control(page, 'Giorno').value, calendar.romeNow().date);
  });

  it('i valori del link si vedono già scelti, con chi deve esserci spuntato', () => {
    const page = open({ kind: 'event' }, `data=${DAY}&dalle=18&alle=19&chi=disponibilita`);
    assert.equal(control(page, 'Giorno').value, DAY);
    assert.equal(control(page, 'Inizio').value, '1080');
    assert.equal(control(page, 'Fine').value, '1140');
    assert.deepEqual(boxes(page).map((label) => [text(label), label.querySelector('input').checked]), [['Anna', true], ['Bruno', true], ['Chiara', false]]);
  });

  it('i quarti d ora del link del calendario si vedono già scelti', () => {
    const page = open({ kind: 'event' }, `data=${DAY}&dalle=9:15&alle=10:45`);
    assert.equal(control(page, 'Inizio').value, '555');
    assert.equal(control(page, 'Fine').value, '645');
    assert.deepEqual([control(page, 'Inizio'), control(page, 'Fine')].map((select) => text(select.selectedOptions[0])), ['09:15', '10:45']);
  });

  it('chi crea è già tra i partecipanti, e si può togliere', () => {
    const page = open({ kind: 'event' });
    assert.deepEqual(boxes(page).map((label) => label.querySelector('input').checked), [true, false, false]);
  });

  it('scegliere un orario scrive i minuti, la scelta vuota lo toglie', async () => {
    const page = open({ kind: 'event' });
    const start = control(page, 'Inizio');
    typeInto(start, '1425');
    typeInto(start, '');
    assert.equal(start.value, '');
    fill(page, { date: DAY, start: '1425', end: '1440' });
    let created = null;
    api.createItem = async (args) => {
      created = args;
      return item({ id: NEW_ID, kind: 'event', title: args.title, data: args.data });
    };
    byText(page, 'button', 'Crea').click();
    await flush(10);
    assert.deepEqual(created.data, { date: DAY, start: 1425, end: 1440, participants: [ME] });
  });

  it('luogo e dettagli hanno i limiti degli eventi: 200 e 2000 caratteri', () => {
    const page = open({ kind: 'event' });
    assert.equal(control(page, 'Luogo').getAttribute('maxlength'), '200');
    assert.equal(control(page, 'Dettagli').getAttribute('maxlength'), '2000');
    assert.equal(open({ kind: 'contact' }).querySelector('.form-grid input[type="text"]').getAttribute('maxlength'), '300');
  });

  it('Indietro e Annulla portano all agenda', () => {
    const page = open({ kind: 'event' }, `data=${DAY}`);
    assert.equal(page.querySelector('.back-link').getAttribute('href'), '#/squadra/agenda');
    byText(page, 'button', 'Annulla').click();
    assert.equal(location.hash, '#/squadra/agenda');
  });

  it('Annulla su un nuovo evento aperto da un ora del calendario torna alla settimana da cui si veniva, come Indietro', async () => {
    const week = '#/squadra/agenda?modo=settimana&data=2027-01-20';
    router.navigate(week.slice(1));
    await flush(5);
    outlet.querySelector('.ag-slot[data-focus="slot-2027-01-18-10"]').click();
    await flush(5);
    assert.equal(location.hash, '#/nuovo/event?data=2027-01-18&dalle=10:00&alle=11:00');
    const length = history.length;
    byText(outlet, 'button', 'Annulla').click();
    await flush(10);
    assert.equal(location.hash, week);
    assert.equal(history.length, length, 'nessuna voce nuova nella cronologia');
    assert.ok(outlet.querySelector('.ag-col[data-date="2027-01-18"]'));
  });
});

describe('dopo il salvataggio di un evento si torna al calendario e la cronologia si ripulisce', () => {
  // L orologio è lontano dai giorni degli eventi (mercoledì 10 marzo 2027): l agenda di oggi non li mostra, quindi dopo il
  // salvataggio si apre sul loro giorno. Da un periodo che li mostra già l indirizzo resta com è (casi qui sopra).
  beforeEach(() => mock.timers.enable({ apis: ['Date'], now: new Date(Date.UTC(2027, 2, 10, 9, 0, 0)) }));
  afterEach(() => mock.timers.reset());
  const WEEK = '/squadra/agenda?modo=settimana&data=2026-12-08';
  const MONTH = '/squadra/agenda?modo=mese&data=2026-12-15';
  const go = async (path) => {
    router.navigate(path);
    await flush(10);
  };
  const place = () => history.state?.navIndex;
  const createsEvents = () => {
    api.createItem = async (args) => item({ id: NEW_ID, kind: 'event', title: args.title, data: args.data });
  };
  const savesEvents = () => {
    api.saveItem = async (args) => ({
      status: 'ok',
      item: item({ ...store.getItem(EVENT_IDS.team), version: 2, title: args.snapshot.title, data: args.snapshot.data }),
    });
  };
  const openEventWindow = (id) => outlet.querySelector(`.ag-ev[data-event="${id}"]`).click();

  describe('l indirizzo del calendario dopo il salvataggio', () => {
    // Lunedì 7 dicembre 2026 alle 10 in Italia: il giorno da cui parte l agenda quando l indirizzo non ha una data.
    const AFTER_SAVE_NOW = new Date(Date.UTC(2026, 11, 7, 9, 0, 0));
    const CASES = [
      // Senza data nell indirizzo l agenda mostra il periodo di oggi (lunedì 7 dicembre) e lo segue: resta così se mostra già l evento.
      ['dall agenda senza scelte un evento di questa settimana lascia l indirizzo com è', '/squadra/agenda', { date: '2026-12-10' }, false, '/squadra/agenda'],
      ['dall agenda senza scelte un evento della settimana dopo porta al suo giorno', '/squadra/agenda', { date: '2026-12-14' }, false, '/squadra/agenda?data=2026-12-14'],
      ['sul telefono l elenco da oggi mostra ancora il 20 e resta com è', '/squadra/agenda', { date: '2026-12-20' }, true, '/squadra/agenda'],
      ['sul telefono l elenco da oggi mostra ancora il 3 gennaio', '/squadra/agenda', { date: '2027-01-03' }, true, '/squadra/agenda'],
      ['sul telefono l elenco da oggi non mostra più il 4 gennaio', '/squadra/agenda', { date: '2027-01-04' }, true, '/squadra/agenda?data=2027-01-04'],
      ['solo il filtro: il mese di oggi resta com è per un giorno di dicembre', '/squadra/agenda?vista=miei&modo=mese', { date: '2026-12-31' }, false, '/squadra/agenda?vista=miei&modo=mese'],
      ['la settimana che mostra già l evento resta com è', WEEK, { date: '2026-12-10' }, false, WEEK],
      ['l ultimo giorno della settimana mostrata (domenica 13) la lascia com è', WEEK, { date: '2026-12-13' }, false, WEEK],
      ['il lunedì dopo (14) sposta la settimana sul giorno dell evento', WEEK, { date: '2026-12-14' }, false, '/squadra/agenda?modo=settimana&data=2026-12-14'],
      ['un evento spostato due settimane dopo porta la settimana con sé', WEEK, { date: '2026-12-21' }, false, '/squadra/agenda?modo=settimana&data=2026-12-21'],
      ['il mese lascia com è un giorno della sua griglia anche se di novembre (30)', MONTH, { date: '2026-11-30' }, false, MONTH],
      ['il mese si sposta per un giorno fuori dalla griglia (29 novembre)', MONTH, { date: '2026-11-29' }, false, '/squadra/agenda?modo=mese&data=2026-11-29'],
      ['un evento di più giorni che entra nella settimana la lascia com è', WEEK, { date: '2026-12-05', end_date: '2026-12-08' }, false, WEEK],
      ['vista e filtro restano, con il giorno nuovo', '/squadra/agenda?vista=miei&modo=giorno&data=2026-12-09', { date: '2026-12-10' }, false, '/squadra/agenda?vista=miei&modo=giorno&data=2026-12-10'],
      ['l elenco dal primo dicembre mostra ancora il 28', '/squadra/agenda?modo=elenco&data=2026-12-01', { date: '2026-12-28' }, false, '/squadra/agenda?modo=elenco&data=2026-12-01'],
      ['l elenco dal primo dicembre non mostra più il 29', '/squadra/agenda?modo=elenco&data=2026-12-01', { date: '2026-12-29' }, false, '/squadra/agenda?modo=elenco&data=2026-12-29'],
      ['senza vista sul computer vale la settimana', '/squadra/agenda?data=2026-12-08', { date: '2026-12-20' }, false, '/squadra/agenda?data=2026-12-20'],
      ['senza vista sul telefono vale l elenco, che mostra ancora il 20', '/squadra/agenda?data=2026-12-08', { date: '2026-12-20' }, true, '/squadra/agenda?data=2026-12-08'],
      ['da una pagina che non è l agenda un evento di questa settimana apre l agenda di oggi', '/squadra/disponibilita?vista=miei', { date: '2026-12-10' }, false, '/squadra/agenda'],
      ['da una pagina che non è l agenda un evento lontano apre l agenda sul suo giorno', '/squadra/disponibilita?vista=miei', { date: '2027-02-10' }, false, '/squadra/agenda?data=2027-02-10'],
      ['un evento senza giorno valido non cambia l indirizzo', WEEK, { date: 'domani' }, false, WEEK],
    ];
    for (const [name, key, data, phone, expected] of CASES) {
      it(name, () => assert.equal(editorEvent.agendaAfterSave(key, data, { phone, now: AFTER_SAVE_NOW }), expected));
    }
  });

  it('un nuovo evento da un ora della settimana torna a quella settimana, al suo posto nella cronologia', async () => {
    createsEvents();
    await go(WEEK);
    const at = place();
    outlet.querySelector('.ag-slot[data-focus="slot-2026-12-10-9"]').click();
    await flush(10);
    assert.equal(location.hash, '#/nuovo/event?data=2026-12-10&dalle=9:00&alle=10:00');
    assert.equal(place(), at + 1);
    fill(outlet, { title: 'Prova' });
    byText(outlet, 'button', 'Crea').click();
    await flush(20);
    assert.equal(location.hash, `#${WEEK}`);
    assert.equal(place(), at, 'il modulo non resta dietro Indietro');
    assert.ok(outlet.querySelector('.ag-col[data-date="2026-12-10"]'));
    assert.equal(toasts(), 'Salvato: Evento.');
  });

  it('dopo il ritorno Indietro porta alla pagina prima del calendario, non al modulo', async () => {
    createsEvents();
    await go('/idee');
    await go(WEEK);
    outlet.querySelector('.ag-slot[data-focus="slot-2026-12-10-9"]').click();
    await flush(10);
    fill(outlet, { title: 'Prova' });
    byText(outlet, 'button', 'Crea').click();
    await flush(20);
    assert.equal(location.hash, `#${WEEK}`);
    history.back();
    await flush(20);
    assert.equal(location.hash, '#/idee');
  });

  it('una modifica dalla finestra dell evento nel mese torna allo stesso mese', async () => {
    savesEvents();
    await go(MONTH);
    const at = place();
    openEventWindow(EVENT_IDS.team);
    byText(dialog(), 'a', 'Modifica').click();
    await flush(10);
    assert.equal(location.hash, `#/modifica/${EVENT_IDS.team}`);
    typeInto(control(outlet, 'Fine'), '1170');
    byText(outlet, 'button', 'Salva').click();
    await flush(20);
    assert.equal(location.hash, `#${MONTH}`);
    assert.equal(place(), at);
  });

  it('una modifica aperta dalla pagina dell evento torna al calendario saltando anche quella pagina', async () => {
    savesEvents();
    await go(WEEK);
    const at = place();
    await go(`/elemento/${EVENT_IDS.team}`);
    await go(`/modifica/${EVENT_IDS.team}`);
    assert.equal(place(), at + 2);
    typeInto(control(outlet, 'Fine'), '1170');
    byText(outlet, 'button', 'Salva').click();
    await flush(20);
    assert.equal(location.hash, `#${WEEK}`);
    assert.equal(place(), at);
  });

  it('un evento spostato in un altra settimana riporta al calendario su quella settimana, allo stesso posto', async () => {
    savesEvents();
    await go(WEEK);
    const at = place();
    await go(`/modifica/${EVENT_IDS.team}`);
    typeInto(control(outlet, 'Giorno'), '2026-12-21');
    byText(outlet, 'button', 'Salva').click();
    await flush(20);
    assert.equal(location.hash, '#/squadra/agenda?modo=settimana&data=2026-12-21');
    assert.equal(place(), at);
    assert.ok(outlet.querySelector('.ag-col[data-date="2026-12-21"]'));
  });

  it('dalla disponibilità («Fissa qui») il calendario prende il posto del modulo e Indietro torna alla disponibilità', async () => {
    createsEvents();
    await go('/squadra/disponibilita');
    await go('/nuovo/event?data=2026-12-10&dalle=9&alle=10&chi=disponibilita');
    const at = place();
    fill(outlet, { title: 'Prova' });
    byText(outlet, 'button', 'Crea').click();
    await flush(20);
    assert.equal(location.hash, '#/squadra/agenda?data=2026-12-10');
    assert.equal(place(), at, 'nessuna voce nuova: il calendario sostituisce il modulo');
    history.back();
    await flush(20);
    assert.equal(location.hash, '#/squadra/disponibilita');
  });

  it('Annulla su una modifica aperta dalla finestra torna al calendario senza voci nuove', async () => {
    await go(MONTH);
    const at = place();
    openEventWindow(EVENT_IDS.team);
    byText(dialog(), 'a', 'Modifica').click();
    await flush(10);
    byText(outlet, 'button', 'Annulla').click();
    await flush(20);
    assert.equal(location.hash, `#${MONTH}`);
    assert.equal(place(), at);
  });
});

describe('controlli prima di salvare un evento', () => {
  const PROBLEMS = [
    ['senza nome', { title: '', details: 'Solo i dettagli' }, 'Manca il campo "Nome dell\'evento".'],
    ['senza giorno', { date: '' }, 'Scegli il giorno dell\'evento.'],
    ['solo l inizio', { start: '1080' }, 'Scegli sia l\'inizio sia la fine, oppure lasciali vuoti tutti e due per un evento di tutto il giorno.'],
    ['solo la fine', { end: '1140' }, 'Scegli sia l\'inizio sia la fine, oppure lasciali vuoti tutti e due per un evento di tutto il giorno.'],
    ['la fine uguale all inizio', { start: '1080', end: '1080' }, 'La fine deve venire dopo l\'inizio.'],
    ['la fine 15 minuti prima dell inizio', { start: '1080', end: '1065' }, 'La fine deve venire dopo l\'inizio.'],
    ['la fine a 00:00 con l inizio a 00:00', { start: '0', end: '0' }, 'La fine deve venire dopo l\'inizio.'],
    ['un ultimo giorno con gli orari', { start: '1080', end: '1140', end_date: '2026-12-11' }, 'L\'ultimo giorno vale solo per un evento di tutto il giorno: togli inizio e fine, oppure l\'ultimo giorno.'],
    ['l ultimo giorno uguale al primo', { end_date: DAY }, 'L\'ultimo giorno deve venire dopo il giorno dell\'evento.'],
    ['l ultimo giorno prima del primo', { end_date: '2026-12-09' }, 'L\'ultimo giorno deve venire dopo il giorno dell\'evento.'],
    ['l ultimo giorno 14 giorni dopo il primo', { end_date: '2026-12-24' }, 'L\'ultimo giorno può essere al massimo 13 giorni dopo il primo.'],
    ['l ultimo giorno 14 giorni dopo, a cavallo dell anno', { date: '2026-12-25', end_date: '2027-01-08' }, 'L\'ultimo giorno può essere al massimo 13 giorni dopo il primo.'],
  ];
  for (const [name, values, message] of PROBLEMS) {
    it(`${name}: «${message}» e nessun salvataggio`, async () => {
      api.createItem = async () => assert.fail('non deve salvare');
      const page = open({ kind: 'event' }, `data=${DAY}`);
      fill(page, values);
      byText(page, 'button', 'Crea').click();
      await flush();
      assert.equal(text(page.querySelector('.error-box')), message);
    });
  }

  it('senza partecipanti lo dice e non salva', async () => {
    api.createItem = async () => assert.fail('non deve salvare');
    const page = open({ kind: 'event' }, `data=${DAY}`);
    fill(page);
    tick(box(page, 'Anna'), false);
    byText(page, 'button', 'Crea').click();
    await flush();
    assert.equal(text(page.querySelector('.error-box')), 'Scegli almeno una persona che partecipa.');
  });

  const HALF_CHANGES = [
    ['solo l inizio in un evento di tutto il giorno', EVENT_IDS.days, 'Inizio', '1080', 'Scegli sia l\'inizio sia la fine, oppure lasciali vuoti tutti e due per un evento di tutto il giorno.'],
    ['un ultimo giorno in un evento con gli orari', EVENT_IDS.team, 'Ultimo giorno', '2026-12-10', 'L\'ultimo giorno vale solo per un evento di tutto il giorno: togli inizio e fine, oppure l\'ultimo giorno.'],
  ];
  for (const [name, id, label, value, message] of HALF_CHANGES) {
    it(`${name} conta come modifica: Salva si attiva e dice cosa non va`, async () => {
      api.saveItem = async () => assert.fail('non deve salvare');
      const page = open({ id });
      const save = byText(page, 'button', 'Salva');
      assert.equal(save.disabled, true);
      typeInto(control(page, label), value);
      assert.equal(save.disabled, false);
      save.click();
      await flush();
      assert.equal(text(page.querySelector('.error-box')), message);
      typeInto(control(page, label), '');
      assert.equal(save.disabled, true);
    });
  }

  const ACCEPTED = [
    ['da 00:00 a 00:15', { start: '0', end: '15' }, { start: 0, end: 15 }],
    ['da 23:45 a 24:00', { start: '1425', end: '1440' }, { start: 1425, end: 1440 }],
    ['da 00:00 a 24:00', { start: '0', end: '1440' }, { start: 0, end: 1440 }],
    ['fino al giorno dopo', { end_date: '2026-12-11' }, { end_date: '2026-12-11' }],
    ['fino a 13 giorni dopo', { end_date: '2026-12-23' }, { end_date: '2026-12-23' }],
    ['fino a 13 giorni dopo, a cavallo dell anno', { date: '2026-12-25', end_date: '2027-01-07' }, { date: '2026-12-25', end_date: '2027-01-07' }],
    ['tutto il giorno, un giorno solo', {}, {}],
  ];
  for (const [name, values, expected] of ACCEPTED) {
    it(`si salva un evento ${name}`, async () => {
      let created = null;
      api.createItem = async (args) => {
        created = args;
        return item({ id: NEW_ID, kind: 'event', title: args.title, data: args.data });
      };
      const page = open({ kind: 'event' }, `data=${DAY}`);
      fill(page, values);
      byText(page, 'button', 'Crea').click();
      await flush(10);
      assert.equal(page.querySelector('.error-box'), null);
      assert.deepEqual(created.data, { date: DAY, participants: [ME], ...expected });
    });
  }

  for (const [count, ok] of [[29, true], [30, true], [31, false]]) {
    it(`con ${count} partecipanti ${ok ? 'si salva' : 'dice che sono al massimo 30'}`, async () => {
      store.setMembers([...members(), ...extraPeople(30)]);
      let created = null;
      api.createItem = async (args) => {
        created = args;
        return item({ id: NEW_ID, kind: 'event', title: args.title, data: args.data });
      };
      const page = open({ kind: 'event' }, `data=${DAY}`);
      fill(page);
      boxes(page).slice(3, 3 + count - 1).forEach((label) => tick(label.querySelector('input'), true));
      byText(page, 'button', 'Crea').click();
      await flush(10);
      if (ok) {
        assert.equal(created.data.participants.length, count);
      } else {
        assert.equal(created, null);
        assert.equal(text(page.querySelector('.error-box')), 'Al massimo 30 partecipanti.');
      }
    });
  }
});

describe('salvataggio di un evento', () => {
  // L orologio è lontano dai giorni degli eventi (mercoledì 10 marzo 2027): l agenda di oggi non li mostra, quindi dopo il
  // salvataggio si apre sul loro giorno. Da un periodo che li mostra già l indirizzo resta com è (casi qui sopra).
  beforeEach(() => mock.timers.enable({ apis: ['Date'], now: new Date(Date.UTC(2027, 2, 10, 9, 0, 0)) }));
  afterEach(() => mock.timers.reset());
  it('un nuovo evento si crea con il tipo event, i dati puliti e il messaggio, poi si torna al calendario sul suo giorno', async () => {
    let created = null;
    api.createItem = async (args) => {
      created = args;
      return item({ id: NEW_ID, kind: 'event', title: args.title, data: args.data });
    };
    const page = open({ kind: 'event' }, `data=${DAY}&dalle=18&alle=19`);
    fill(page, { title: '  Call con il fornitore  ', place: '  https://meet.example.com/x  ', details: '  Portare i conti\n\n' });
    tick(box(page, 'Chiara'), true);
    typeInto(page.querySelector('.save-bar input'), 'fissata dalla disponibilità');
    byText(page, 'button', 'Crea').click();
    await flush(10);
    assert.deepEqual(created, {
      kind: 'event',
      title: 'Call con il fornitore',
      status: null,
      ideaId: null,
      message: 'fissata dalla disponibilità',
      data: { date: DAY, start: 1080, end: 1140, participants: [ME, ADVISOR], place: 'https://meet.example.com/x', details: 'Portare i conti' },
    });
    assert.equal(location.hash, `#/squadra/agenda?data=${DAY}`);
    assert.equal(toasts(), 'Salvato: Evento.');
  });

  it('un evento di più giorni si salva con l ultimo giorno e senza orari', async () => {
    let created = null;
    api.createItem = async (args) => {
      created = args;
      return item({ id: NEW_ID, kind: 'event', title: args.title, data: args.data });
    };
    const page = open({ kind: 'event' }, `data=${DAY}`);
    fill(page, { title: 'Fiera', end_date: '2026-12-12' });
    byText(page, 'button', 'Crea').click();
    await flush(10);
    assert.deepEqual(created.data, { date: DAY, end_date: '2026-12-12', participants: [ME] });
  });

  it('modificare un evento parte dai suoi valori e salva quelli cambiati', async () => {
    let saved = null;
    api.saveItem = async (args) => {
      saved = args;
      return { status: 'ok', item: item({ ...store.getItem(EVENT_IDS.team), version: 2, title: args.snapshot.title, data: args.snapshot.data }) };
    };
    const page = open({ id: EVENT_IDS.team });
    assert.equal(text(page.querySelector('h1')), 'Modifica: Riunione con il mentor');
    assert.equal(control(page, 'Giorno').value, '2026-12-09');
    assert.equal(control(page, 'Inizio').value, '1080');
    assert.equal(control(page, 'Fine').value, '1140');
    assert.equal(control(page, 'Luogo').value, 'https://meet.example.com/alfa');
    assert.deepEqual(boxes(page).map((label) => label.querySelector('input').checked), [true, true, false]);
    assert.ok(page.querySelector('.event-note'));
    assert.equal(page.querySelector('.back-link').getAttribute('href'), `#/elemento/${EVENT_IDS.team}`);
    typeInto(control(page, 'Fine'), '1170');
    byText(page, 'button', 'Salva').click();
    await flush(10);
    assert.equal(saved.id, EVENT_IDS.team);
    assert.equal(saved.baseVersion, 1);
    assert.deepEqual(saved.snapshot.data, {
      date: '2026-12-09',
      start: 1080,
      end: 1170,
      participants: [ME, OTHER],
      place: 'https://meet.example.com/alfa',
      details: 'Portare le domande',
    });
    assert.equal(location.hash, '#/squadra/agenda?data=2026-12-09');
  });

  it('passare a tutto il giorno toglie inizio e fine', async () => {
    let saved = null;
    api.saveItem = async (args) => {
      saved = args;
      return { status: 'ok', item: item({ ...store.getItem(EVENT_IDS.team), version: 2, data: args.snapshot.data }) };
    };
    const page = open({ id: EVENT_IDS.team });
    typeInto(control(page, 'Inizio'), '');
    typeInto(control(page, 'Fine'), '');
    byText(page, 'button', 'Salva').click();
    await flush(10);
    assert.equal('start' in saved.snapshot.data || 'end' in saved.snapshot.data, false);
  });

  it('chi non è più nel progetto resta tra i partecipanti come ex membro e si può togliere', async () => {
    store.applyItem(item({ ...store.getItem(EVENT_IDS.team), version: 2, data: { ...store.getItem(EVENT_IDS.team).data, participants: [ME, GONE] } }));
    let saved = null;
    api.saveItem = async (args) => {
      saved = args;
      return { status: 'ok', item: item({ ...store.getItem(EVENT_IDS.team), version: 2, data: args.snapshot.data }) };
    };
    const page = open({ id: EVENT_IDS.team });
    assert.deepEqual(boxes(page).map((label) => [text(label), label.querySelector('input').checked]), [['Anna', true], ['Bruno', false], ['Chiara', false], ['Ex membro', true]]);
    tick(box(page, 'Ex membro'), false);
    byText(page, 'button', 'Salva').click();
    await flush(10);
    assert.deepEqual(saved.snapshot.data.participants, [ME]);
  });

  it('un advisor non può creare né modificare eventi: lo dice', () => {
    store.setMembers(members().map((m) => (m.user_id === ME ? { ...m, role: 'advisor' } : m)));
    const message = 'Solo admin e membri possono creare e modificare gli eventi. Gli advisor li vedono e li commentano.';
    assert.equal(text(open({ kind: 'event' }).querySelector('.error-box')), message);
    assert.equal(text(open({ id: EVENT_IDS.team }).querySelector('.error-box')), message);
    assert.match(text(open({ kind: 'idea' }).querySelector('.error-box')), /^Solo i membri del team possono modificare le board/);
  });

  it('un evento nel cestino non si modifica', () => {
    store.applyItem(item({ ...store.getItem(EVENT_IDS.team), version: 2, deleted_at: '2026-12-01T10:00:00Z' }));
    assert.match(text(open({ id: EVENT_IDS.team }).querySelector('.error-box')), /archiviato/);
  });
});

describe('pagina di un evento', () => {
  const row = (label) => [...outlet.querySelectorAll('.event-view .field-view')].find((f) => text(f.querySelector('dt')) === label);
  const value = (label) => text(row(label)?.querySelector('dd'));

  it('un evento di squadra mostra quando, chi partecipa con avatar e nome, il luogo come link e i dettagli', async () => {
    await visit(`#/elemento/${EVENT_IDS.team}`);
    assert.equal(text(outlet.querySelector('h1')), 'Riunione con il mentor');
    assert.equal(text(outlet.querySelector('.kind-eyebrow')), 'Evento');
    assert.deepEqual([...outlet.querySelectorAll('.event-view dt')].map((d) => text(d)), ['Quando', 'Partecipanti', 'Luogo', 'Dettagli']);
    assert.equal(value('Quando'), 'Mercoledì 9 dic 2026, 18:00-19:00');
    const people = [...row('Partecipanti').querySelectorAll('.member-chip')];
    assert.deepEqual(people.map((chip) => text(chip.lastChild)), ['Anna', 'Bruno']);
    assert.ok(people.every((chip) => chip.querySelector('.avatar')));
    const link = row('Luogo').querySelector('a');
    assert.equal(link.getAttribute('href'), 'https://meet.example.com/alfa');
    assert.equal(link.getAttribute('target'), '_blank');
    assert.equal(link.getAttribute('rel'), 'noopener noreferrer nofollow');
    assert.equal(text(link), 'https://meet.example.com/alfa');
    assert.equal(value('Dettagli'), 'Portare le domande');
    assert.ok(row('Dettagli').querySelector('.text-block'));
  });

  it('un evento di una persona sola ha il luogo come testo e nessun dettaglio', async () => {
    await visit(`#/elemento/${EVENT_IDS.single}`);
    assert.equal(value('Quando'), 'Giovedì 10 dic 2026, 09:00-12:00');
    assert.equal(value('Luogo'), 'Aula 3');
    assert.equal(row('Luogo').querySelector('a'), null);
    assert.equal(row('Dettagli'), undefined);
  });

  it('un evento di più giorni dice il primo e l ultimo giorno', async () => {
    await visit(`#/elemento/${EVENT_IDS.days}`);
    assert.equal(value('Quando'), 'Da venerdì 11 dic 2026 a domenica 13 dic 2026');
    assert.deepEqual([...row('Partecipanti').querySelectorAll('.member-chip')].map((chip) => text(chip.lastChild)), ['Anna', 'Chiara']);
    assert.equal(row('Luogo'), undefined);
  });

  it('un evento di tutto il giorno in un giorno solo lo dice', async () => {
    store.applyItem(item({ ...store.getItem(EVENT_IDS.days), version: 2, data: { date: DAY, participants: [ME] } }));
    await visit(`#/elemento/${EVENT_IDS.days}`);
    assert.equal(value('Quando'), 'Giovedì 10 dic 2026, tutto il giorno');
  });

  it('un evento che finisce a mezzanotte finisce alle 24:00', async () => {
    store.applyItem(item({ ...store.getItem(EVENT_IDS.single), version: 2, data: { date: DAY, start: 1380, end: 1440, participants: [OTHER] } }));
    await visit(`#/elemento/${EVENT_IDS.single}`);
    assert.equal(value('Quando'), 'Giovedì 10 dic 2026, 23:00-24:00');
  });

  // The place as written, and the address its link opens (null: no link).
  const PLACES = [
    ['https://meet.example.com/a?b=1', 'https://meet.example.com/a?b=1'],
    ['http://example.com', 'http://example.com'],
    ['HTTPS://EXAMPLE.COM/X', 'HTTPS://EXAMPLE.COM/X'],
    ['https://meet.example.com/x (codice 123)', 'https://meet.example.com/x'],
    ['https://example.com/aula.', 'https://example.com/aula'],
    ['https://e.it', 'https://e.it'],
    ['javascript:alert(1)', null],
    ['JavaScript:alert(1)//https://x.it', null],
    ['data:text/html,<script>alert(1)</script>', null],
    ['mailto:anna@example.com', null],
    ['ftp://example.com', null],
    ['www.example.com', null],
    ['https://', null],
    ['https:/example.com', null],
    ['//example.com', null],
    ['Via Roma 1, https://maps.example.com', null],
    ['Aula 3', null],
  ];
  for (const [place, href] of PLACES) {
    it(`il luogo ${JSON.stringify(place)} ${href ? `ha un link a ${href} che apre una nuova scheda` : 'resta testo'}`, async () => {
      store.applyItem(item({ ...store.getItem(EVENT_IDS.single), version: 2, data: { date: DAY, participants: [OTHER], place } }));
      await visit(`#/elemento/${EVENT_IDS.single}`);
      const links = [...row('Luogo').querySelectorAll('a')];
      assert.equal(value('Luogo'), place);
      if (href) {
        assert.equal(links.length, 1);
        assert.equal(links[0].getAttribute('href'), href);
        assert.equal(text(links[0]), href);
        assert.equal(links[0].getAttribute('rel'), 'noopener noreferrer nofollow');
        assert.equal(links[0].getAttribute('target'), '_blank');
      } else {
        assert.deepEqual(links, []);
      }
    });
  }

  it('un testo malevolo nel titolo, nel luogo e nei dettagli resta testo', async () => {
    eventItems({ monday: MONDAY, xss: true }).forEach((i) => store.applyItem({ ...i, version: 2 }));
    for (const id of Object.values(EVENT_IDS)) {
      const body = await visit(`#/elemento/${id}`);
      assert.ok(body.includes(XSS), id);
      assert.equal(outlet.querySelector('img, script'), null, id);
    }
    assert.equal(window.__xss, undefined);
  });

  it('Indietro porta all agenda e ci sono Modifica, Versioni e il cestino', async () => {
    await visit(`#/elemento/${EVENT_IDS.team}`);
    assert.equal(outlet.querySelector('.back-link').getAttribute('href'), '#/squadra/agenda');
    assert.equal(byText(outlet, '.page-actions .btn', 'Modifica').getAttribute('href'), `#/modifica/${EVENT_IDS.team}`);
    assert.equal(byText(outlet, '.page-actions .btn', 'Versioni').getAttribute('href'), `#/storico/${EVENT_IDS.team}`);
    assert.ok(outlet.querySelector('.page-actions button[title="Archivia"]'));
    assert.equal(outlet.querySelector('select[aria-label="Stato"]'), null);
    assert.deepEqual([...outlet.querySelectorAll('.tab')].map((t) => text(t)), ['Dettagli', 'Commenti']);
  });

  it('spostare un evento nel cestino chiede conferma e torna all agenda', async () => {
    let deleted = null;
    api.deleteItem = async (id, version) => {
      deleted = { id, version };
      return { status: 'ok', item: item({ ...store.getItem(EVENT_IDS.team), version: 2, deleted_at: '2026-12-04T10:00:00Z' }) };
    };
    await visit(`#/elemento/${EVENT_IDS.team}`);
    outlet.querySelector('.page-actions button[title="Archivia"]').click();
    await flush();
    assert.match(text(dialog()), /«Riunione con il mentor» andrà nel cestino/);
    byText(dialog(), 'button', 'Archivia').click();
    await flush(10);
    assert.deepEqual(deleted, { id: EVENT_IDS.team, version: 1 });
    assert.equal(location.hash, '#/squadra/agenda');
  });

  it('un advisor vede l evento e le versioni, ma non Modifica né il cestino', async () => {
    store.setMembers(members().map((m) => (m.user_id === ME ? { ...m, role: 'advisor' } : m)));
    await visit(`#/elemento/${EVENT_IDS.team}`);
    assert.equal(value('Quando'), 'Mercoledì 9 dic 2026, 18:00-19:00');
    assert.equal(byText(outlet, '.page-actions .btn', 'Modifica'), null);
    assert.equal(outlet.querySelector('.page-actions button[title="Archivia"]'), null);
    assert.ok(byText(outlet, '.page-actions .btn', 'Versioni'));
  });

  it('un evento nel cestino lo dice e non si modifica', async () => {
    store.applyItem(item({ ...store.getItem(EVENT_IDS.team), version: 2, deleted_at: '2026-12-04T10:00:00Z' }));
    const body = await visit(`#/elemento/${EVENT_IDS.team}`);
    assert.match(body, /Questo elemento è nel cestino\./);
    assert.equal(byText(outlet, '.page-actions .btn', 'Modifica'), null);
  });

  it('la scheda Commenti apre la discussione dell evento', async () => {
    const body = await visit(`#/elemento/${EVENT_IDS.team}/commenti`);
    assert.match(body, /Ancora nessun commento\./);
    assert.ok(byText(outlet, 'button', 'Commenta'));
  });

  it('un evento cambiato da un altro si ridisegna', async () => {
    await visit(`#/elemento/${EVENT_IDS.team}`);
    store.applyItem(item({ ...store.getItem(EVENT_IDS.team), version: 2, updated_by: OTHER, data: { ...store.getItem(EVENT_IDS.team).data, start: 1140, end: 1200 } }));
    assert.equal(value('Quando'), 'Mercoledì 9 dic 2026, 19:00-20:00');
  });
});

describe('due persone cambiano lo stesso evento insieme', () => {
  const event = () => store.getItem(EVENT_IDS.team);
  const days = () => store.getItem(EVENT_IDS.days);
  const withData = (source, data, over = {}) => ({ ...snap(source), ...over, data: { ...source.data, ...data } });
  const without = (source, keys) => {
    const copy = snap(source);
    for (const key of keys) delete copy.data[key];
    return copy;
  };

  // First save: conflict with their version; second save: ok. Returns what the second save sent.
  function serverWith(theirs) {
    const sent = [];
    api.saveItem = async ({ baseVersion, snapshot }) => {
      sent.push(snapshot);
      if (baseVersion === 1) return { status: 'conflict', item: theirs };
      return { status: 'ok', item: item({ ...theirs, version: 3, title: snapshot.title, data: snapshot.data }) };
    };
    return sent;
  }

  // Each choice of the conflict window: whose version, and its value as shown.
  const options = (root) => [...root.querySelectorAll('.conflict-option')].map((o) => [text(o.querySelector('.conflict-option-label')), text(o.lastChild)]);
  const theirsOf = (source, data, over = {}) => item({ ...source, version: 2, updated_by: OTHER, ...over, data: { ...source.data, ...data } });

  const CONFLICTS = [
    ['tutti e due cambiano il giorno', () => [withData(event(), { date: '2026-12-10' }), theirsOf(event(), { date: '2026-12-11' })]],
    ['uno cambia il giorno, l altro l ora', () => [withData(event(), { date: '2026-12-10' }), theirsOf(event(), { start: 1140, end: 1200 })]],
    ['uno cambia l inizio, l altro la fine', () => [withData(event(), { start: 1020 }), theirsOf(event(), { end: 1200 })]],
    ['uno lo fa diventare di tutto il giorno, l altro cambia l ora', () => [without(event(), ['start', 'end']), theirsOf(event(), { start: 1140, end: 1200 })]],
    ['tutti e due cambiano l ultimo giorno', () => [withData(days(), { end_date: shiftDay(days().data.end_date, 1) }), theirsOf(days(), { end_date: shiftDay(days().data.end_date, -1) })]],
    ['uno cambia l ultimo giorno, l altro il primo', () => [withData(days(), { end_date: shiftDay(days().data.end_date, 1) }), theirsOf(days(), { date: shiftDay(days().data.date, -1) })]],
  ];
  for (const [name, build] of CONFLICTS) {
    it(`${name}: un solo conflitto, «Quando»`, async () => {
      const [mine, theirs] = build();
      const source = store.getItem(theirs.id);
      serverWith(theirs);
      let seen = null;
      await merge.saveWithMerge(source, snap(source), mine, '', {
        resolveConflict: async ({ kind, conflicts }) => {
          seen = { kind, paths: conflicts.map((c) => c.path) };
          return conflicts.map(() => 'mine');
        },
      });
      assert.deepEqual(seen, { kind: 'event', paths: ['data.when'] });
    });
  }

  it('scegliere la loro versione di «Quando» salva il loro giorno e le loro ore, come numeri', async () => {
    const sent = serverWith(theirsOf(event(), { date: '2026-12-11', start: 1140, end: 1200 }));
    await merge.saveWithMerge(event(), snap(event()), withData(event(), { date: '2026-12-10' }), '', { resolveConflict: async () => ['theirs'] });
    assert.deepEqual(sent[1].data, { date: '2026-12-11', start: 1140, end: 1200, participants: [ME, OTHER], place: 'https://meet.example.com/alfa', details: 'Portare le domande' });
  });

  it('scegliere la propria versione di «Quando» salva il proprio giorno con le ore di prima', async () => {
    const sent = serverWith(theirsOf(event(), { start: 1140, end: 1200 }));
    await merge.saveWithMerge(event(), snap(event()), withData(event(), { date: '2026-12-10' }), '', { resolveConflict: async () => ['mine'] });
    assert.deepEqual(sent[1].data, { date: '2026-12-10', start: 1080, end: 1140, participants: [ME, OTHER], place: 'https://meet.example.com/alfa', details: 'Portare le domande' });
  });

  it('la finestra del conflitto chiama il campo «Quando» e mostra giorno e ore in parole', async () => {
    const sent = serverWith(theirsOf(event(), { start: 1140, end: 1200 }));
    const pending = merge.saveWithMerge(event(), snap(event()), withData(event(), { date: '2026-12-10' }), '');
    await flush();
    const fieldsets = [...dialog().querySelectorAll('fieldset.conflict')];
    assert.equal(fieldsets.length, 1);
    assert.equal(text(fieldsets[0].querySelector('legend')), 'Quando');
    assert.deepEqual(options(fieldsets[0]), [['La tua versione', '10 dic 2026, 18:00-19:00'], ['La versione di Bruno', '9 dic 2026, 19:00-20:00']]);
    assert.doesNotMatch(text(dialog()), /\|/);
    byText(dialog(), 'button', 'Salva con queste scelte').click();
    await pending;
    assert.equal(sent[1].data.date, '2026-12-10');
  });

  it('la finestra mostra un evento di più giorni e uno di tutto il giorno', async () => {
    serverWith(theirsOf(days(), { date: '2026-12-10' }));
    const pending = merge.saveWithMerge(days(), snap(days()), withData(days(), { end_date: '2026-12-14' }), '');
    await flush();
    assert.deepEqual(options(dialog()), [['La tua versione', 'dall\'11 dic 2026 al 14 dic 2026'], ['La versione di Bruno', 'dal 10 dic 2026 al 13 dic 2026']]);
    byText(dialog(), 'button', 'Annulla').click();
    assert.equal((await pending).cancelled, true);
  });

  const SILENT = [
    ['uno cambia il nome, l altro l ora', () => [{ ...snap(event()), title: 'Riunione spostata' }, theirsOf(event(), { start: 1140, end: 1200 })], { title: 'Riunione spostata', start: 1140, end: 1200, date: '2026-12-09' }],
    ['uno cambia l ora, l altro il nome', () => [withData(event(), { start: 1140, end: 1200 }), theirsOf(event(), {}, { title: 'Nome loro' })], { title: 'Nome loro', start: 1140, end: 1200, date: '2026-12-09' }],
    ['uno cambia il luogo, l altro il giorno', () => [withData(event(), { place: 'Aula 5' }), theirsOf(event(), { date: '2026-12-10' })], { title: 'Riunione con il mentor', place: 'Aula 5', date: '2026-12-10', start: 1080, end: 1140 }],
    ['uno cambia i partecipanti, l altro il giorno', () => [withData(event(), { participants: [ME] }), theirsOf(event(), { date: '2026-12-10' })], { participants: [ME], date: '2026-12-10', start: 1080, end: 1140 }],
    ['uno lo fa diventare di tutto il giorno, l altro cambia i dettagli', () => [without(event(), ['start', 'end']), theirsOf(event(), { details: 'Altre domande' })], { details: 'Altre domande', date: '2026-12-09', start: undefined, end: undefined }],
    ['tutti e due spostano allo stesso giorno e alla stessa ora', () => [withData(event(), { date: '2026-12-10', start: 600 }), theirsOf(event(), { date: '2026-12-10', start: 600 })], { date: '2026-12-10', start: 600, end: 1140 }],
  ];
  for (const [name, build, expected] of SILENT) {
    it(`${name}: si uniscono senza chiedere nulla`, async () => {
      const [mine, theirs] = build();
      const sent = serverWith(theirs);
      const res = await merge.saveWithMerge(event(), snap(event()), mine, '', { resolveConflict: async () => assert.fail('nessun conflitto') });
      assert.equal(res.merged, true);
      const { title, data } = sent[1];
      assert.equal('when' in data, false);
      for (const [key, wanted] of Object.entries(expected)) {
        assert.deepEqual(key === 'title' ? title : data[key], wanted, key);
      }
      assert.match(toasts(), /Le tue modifiche sono state unite a quelle di Bruno\./);
    });
  }

  it('il nome e il «Quando» cambiati da tutti e due sono due conflitti distinti', async () => {
    serverWith(theirsOf(event(), { date: '2026-12-11' }, { title: 'Nome loro' }));
    let paths = null;
    await merge.saveWithMerge(event(), snap(event()), withData(event(), { date: '2026-12-10' }, { title: 'Nome mio' }), '', {
      resolveConflict: async ({ conflicts }) => {
        paths = conflicts.map((c) => c.path).sort();
        return conflicts.map(() => 'mine');
      },
    });
    assert.deepEqual(paths, ['data.when', 'title']);
  });

  it('le altre schede si uniscono ancora campo per campo', async () => {
    const idea = store.getItem(IDS.idea);
    serverWith(item({ ...idea, version: 2, updated_by: OTHER, data: { ...idea.data, sector: 'B', pitch: 'Loro' } }));
    let paths = null;
    await merge.saveWithMerge(idea, snap(idea), { ...snap(idea), data: { ...idea.data, sector: 'C', pitch: 'Mio' } }, '', {
      resolveConflict: async ({ conflicts }) => {
        paths = conflicts.map((c) => c.path).sort();
        return conflicts.map(() => 'mine');
      },
    });
    assert.deepEqual(paths, ['data.pitch', 'data.sector']);
  });
});
