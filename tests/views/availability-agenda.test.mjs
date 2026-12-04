import { describe, it, before, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom, flush, text, byText } from '../setup/dom.mjs';
import { ADVISOR, EVENT_IDS, ME, OTHER, PROJECT, XSS, eventItems, item, members } from '../setup/fixtures.mjs';

// The agenda in the availability page: people in an event are busy at its hours, the hour detail says in which event,
// and admins and members can start a new event from a free time ("Fissa qui").

let api;
let store;
let router;
let app;
let av;
let whoCounts;
let original;
let outlet;
let monday;
let next;

const MINE = 'aaaaaaaa-0000-4000-8000-000000000001';
const THEIRS = 'aaaaaaaa-0000-4000-8000-000000000002';
const ADVISOR_ITEM = 'aaaaaaaa-0000-4000-8000-000000000004';
const EVENT = 'eeeeeeee-0000-4000-8000-000000000001';
const EVENT2 = 'eeeeeeee-0000-4000-8000-000000000002';
const CHOICE_KEY = `bdp:disponibilita-chi:${PROJECT}:${ME}`;
const TEAM = '#/squadra/disponibilita';
const MINE_VIEW = '#/squadra/disponibilita?vista=miei';
// The hours of the grid, 8 to 21: the table of cases is built before the site loads.
const GRID_HOURS = Array.from({ length: 14 }, (_, i) => 8 + i);
const newEvent = (date, start, end) => `#/nuovo/event?data=${date}&dalle=${start}&alle=${end}&chi=disponibilita`;

before(async () => {
  setupDom();
  ({ api } = await import('../../assets/js/lib/api.js'));
  store = await import('../../assets/js/store.js');
  router = await import('../../assets/js/router.js');
  app = await import('../../assets/js/app.js');
  av = await import('../../assets/js/availability.js');
  whoCounts = await import('../../assets/js/views/who-counts.js');
  original = { ...api };
  router.clearRoutes();
  app.registerRoutes();
});

beforeEach(async () => {
  globalThis.__fakeSupabase.reset();
  store.resetStore();
  store.state.user = { id: ME };
  store.setProject({ id: PROJECT, name: 'Alfa', role: 'admin' });
  store.setMembers(members());
  localStorage.clear();
  api.listRevisions = async () => [];
  monday = av.thisMonday();
  next = av.addDays(monday, 7);
  outlet = document.createElement('main');
  document.body.querySelectorAll('dialog, .toasts').forEach((d) => d.remove());
  await router.startRouter(outlet, { fallback: app.notFoundView });
});

afterEach(() => {
  mock.timers.reset();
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

async function nextWeek() {
  outlet.querySelector('button[aria-label="Settimana successiva"]').click();
  await flush(1);
}

const cell = (day, hour) => outlet.querySelector(`.av-cell[data-day="${day}"][data-hour="${hour}"]`);
const detail = () => text(outlet.querySelector('.av-detail'));
const best = () => [...outlet.querySelectorAll('.av-best li')].map((li) => [text(li.querySelector('strong')), text(li.querySelector('span'))]);
const scheduleLinks = (root = outlet) => [...root.querySelectorAll('a')].filter((a) => text(a) === 'Fissa qui');

function availability(id, userId, data) {
  store.applyItem(item({ id, kind: 'availability', title: 'Impegni', created_by: userId, updated_by: userId, data }));
}
const mine = (data) => availability(MINE, ME, data);
const bruno = (data) => availability(THEIRS, OTHER, data);
const chiara = (data) => availability(ADVISOR_ITEM, ADVISOR, data);
const everyDay = (hours) => Object.fromEntries(av.DAY_KEYS.map((day) => [day, hours]));

// An event of the week shown, on day `day` (0 = Monday), with Anna by default.
function event(id, day, data = {}, over = {}) {
  store.applyItem(item({ id, kind: 'event', title: 'Riunione con il mentor', data: { date: av.addDays(next, day), start: 1080, end: 1140, participants: [ME], ...data }, ...over }));
}

function asRole(role) {
  store.setMembers(members().map((m) => (m.user_id === ME ? { ...m, role } : m)));
}

describe('chi è in un evento negli orari della squadra', () => {
  for (const [label, setup, before17] of [
    ['ha segnato quell\'ora come libera', () => mine({ busy: {} }), '2/2'],
    ['ha segnato quell\'ora come impegnata', () => mine({ busy: { mer: [18] } }), '2/2'],
    ['non ha mai segnato i suoi impegni', () => {}, '1/1'],
    ['ha l\'orario tipo scaduto', () => mine({ busy: {}, until: av.addDays(monday, -1) }), '1/1'],
  ]) {
    it(`conta come impegnato all'ora dell'evento anche quando ${label}`, async () => {
      setup();
      bruno({ busy: {} });
      event(EVENT, 2);
      await visit(TEAM);
      await nextWeek();
      assert.equal(text(cell(2, 18)), '1/2', 'Anna è impegnata, Bruno è libero');
      assert.ok(cell(2, 18).classList.contains('av-l3'));
      assert.equal(text(cell(2, 17)), before17, 'l\'ora prima dell\'evento resta com\'era');
      cell(2, 18).click();
      assert.match(detail(), /Liberi: Bruno/);
      assert.match(detail(), /In evento: Anna \(«Riunione con il mentor»\)/);
      assert.doesNotMatch(detail(), /Non si sa|Impegnati/, 'chi è in un evento non compare due volte');
    });
  }

  for (const [start, end, hours] of [
    [1080, 1140, [18]],
    [1050, 1095, [17, 18]],
    [1065, 1080, [17]],
    [420, 480, []],
    [420, 495, [8]],
    [1305, 1440, [21]],
    [0, 1440, GRID_HOURS],
  ]) {
    it(`un evento dalle ${start} alle ${end} (minuti) occupa le ore ${hours.join(', ') || 'nessuna'} della griglia`, async () => {
      mine({ busy: {} });
      event(EVENT, 2, { start, end });
      await visit(TEAM);
      await nextWeek();
      const busy = av.HOURS.filter((hour) => text(cell(2, hour)) === '0/1');
      assert.deepEqual(busy, hours);
      assert.ok(av.HOURS.every((hour) => text(cell(1, hour)) === '1/1'), 'il giorno prima è libero');
    });
  }

  it('un evento di tutto il giorno su più giorni occupa ogni ora di ognuno, e solo quelli', async () => {
    mine({ busy: {} });
    event(EVENT, 4, { start: undefined, end: undefined, end_date: av.addDays(next, 6) });
    await visit(TEAM);
    await nextWeek();
    for (const day of [4, 5, 6]) assert.ok(av.HOURS.every((hour) => text(cell(day, hour)) === '0/1'), `giorno ${day}`);
    assert.ok(av.HOURS.every((hour) => text(cell(3, hour)) === '1/1'));
  });

  it('un evento nel cestino, di un\'altra settimana o di chi non conta non cambia niente', async () => {
    mine({ busy: {} });
    event(EVENT, 2, {}, { deleted_at: '2026-10-20T10:00:00Z' });
    store.applyItem(item({ id: EVENT2, kind: 'event', title: 'Settimana prima', data: { date: av.addDays(monday, 2), start: 1080, end: 1140, participants: [ME] } }));
    store.applyItem(item({ id: 'eeeeeeee-0000-4000-8000-000000000003', kind: 'event', title: 'Advisor', data: { date: av.addDays(next, 2), start: 1080, end: 1140, participants: [ADVISOR] } }));
    await visit(TEAM);
    await nextWeek();
    assert.equal(text(cell(2, 18)), '1/1');
    cell(2, 18).click();
    assert.doesNotMatch(detail(), /In evento/);
  });

  it('un advisor scelto in «Chi deve esserci» conta come impegnato nei suoi eventi', async () => {
    localStorage.setItem(CHOICE_KEY, JSON.stringify({ on: [ADVISOR], off: [] }));
    mine({ busy: {} });
    chiara({ busy: {} });
    eventItems({ monday: next }).forEach((e) => store.applyItem(e));
    await visit(TEAM);
    await nextWeek();
    assert.equal(text(cell(4, 10)), '0/2', 'Anna e Chiara sono alla fiera');
    cell(4, 10).click();
    assert.match(detail(), /In evento: Anna \(«Fiera di settore»\), Chiara \(«Fiera di settore»\)/);
    assert.match(detail(), /Non si sa: Bruno/);
  });

  it('il dettaglio dell\'ora elenca ogni persona con i suoi eventi, separati da virgole', async () => {
    mine({ busy: { mer: [18] } });
    bruno({ busy: { mer: [18] } });
    chiara({ busy: {} });
    localStorage.setItem(CHOICE_KEY, JSON.stringify({ on: [ADVISOR], off: [] }));
    event(EVENT, 2, { participants: [ME, OTHER] }, { title: 'Call fornitore' });
    event(EVENT2, 2, { start: 1095, end: 1200 }, { title: 'Esame' });
    await visit(TEAM);
    await nextWeek();
    cell(2, 18).click();
    assert.match(detail(), /Liberi: Chiara/);
    assert.match(detail(), /In evento: Anna \(«Call fornitore», «Esame»\), Bruno \(«Call fornitore»\)/);
    assert.doesNotMatch(detail(), /Impegnati/);
    cell(2, 19).click();
    assert.match(detail(), /Liberi: Bruno e Chiara/);
    assert.match(detail(), /In evento: Anna \(«Esame»\)/);
  });

  it('chi è impegnato senza evento resta tra gli impegnati, accanto a chi è in un evento', async () => {
    mine({ busy: {} });
    bruno({ busy: { mer: [18] } });
    event(EVENT, 2);
    await visit(TEAM);
    await nextWeek();
    cell(2, 18).click();
    assert.match(detail(), /Impegnati: Bruno/);
    assert.match(detail(), /In evento: Anna/);
  });

  it('gli orari migliori evitano l\'ora dell\'evento', async () => {
    const busyButWednesday = { ...everyDay(av.HOURS), mer: [] };
    mine({ busy: busyButWednesday });
    bruno({ busy: busyButWednesday });
    const wednesday = av.addDays(next, 2);
    await visit(TEAM);
    await nextWeek();
    assert.deepEqual(best(), [[av.slotLabel(wednesday, 8, 22), 'tutti liberi']]);
    event(EVENT, 2, { participants: [ME, OTHER] });
    assert.deepEqual(best(), [
      [av.slotLabel(wednesday, 8, 18), 'tutti liberi'],
      [av.slotLabel(wednesday, 19, 22), 'tutti liberi'],
    ]);
  });

  it('il titolo di un evento si mostra come testo, mai come HTML', async () => {
    mine({ busy: {} });
    event(EVENT, 2, {}, { title: `Riunione ${XSS}` });
    await visit(TEAM);
    await nextWeek();
    cell(2, 18).click();
    assert.match(detail(), /In evento: Anna \(«Riunione <img/);
    assert.equal(outlet.querySelector('.av-detail img, .av-detail script'), null);
    assert.equal(window.__xss, undefined);
  });
});

describe('orari migliori vuoti con gli eventi', () => {
  const NONE_MARKED = 'Nessuna delle persone scelte ha segnato i suoi impegni per la settimana scelta.';
  const bestCard = () => text(outlet.querySelector('.av-best-card'));
  // Anna's busy hours known only from Monday to Wednesday of the week shown, all of them busy.
  const partlyBusy = () => mine({ busy: everyDay(av.HOURS), until: av.addDays(next, 2) });

  for (const [label, setup, noneMarked] of [
    ['nessuno ha segnato i suoi impegni e non ci sono eventi', () => {}, true],
    ['nessuno ha segnato i suoi impegni e c\'è un evento di due persone', () => event(EVENT, 1, { start: 600, end: 660, participants: [ME, OTHER] }), true],
    ['nessuno ha segnato i suoi impegni e c\'è un evento di tutto il giorno su più giorni', () => event(EVENT, 4, { start: undefined, end: undefined, end_date: av.addDays(next, 6), participants: [ME, OTHER] }), true],
    ['Anna ha l\'orario tipo scaduto e c\'è un evento', () => { mine({ busy: {}, until: av.addDays(monday, -1) }); event(EVENT, 2); }, true],
    ['Anna ha segnato solo i primi tre giorni, tutti impegnati, e c\'è un evento', () => { partlyBusy(); event(EVENT, 4, { participants: [ME, OTHER] }); }, false],
  ]) {
    it(`quando ${label} la scheda dice ${noneMarked ? 'che nessuno ha segnato i suoi impegni' : 'che non c\'è un orario in comune'}`, async () => {
      setup();
      await visit(TEAM);
      await nextWeek();
      assert.deepEqual(best(), []);
      if (noneMarked) assert.match(bestCard(), new RegExp(NONE_MARKED.replace(/\./g, '\\.')));
      else assert.match(bestCard(), new RegExp(`Nessun orario libero in comune ${av.weekLabel(next)}\\.`));
    });
  }

  it('in questa settimana un evento non fa dire che manca un orario in comune quando nessuno ha segnato niente', async () => {
    store.applyItem(item({ id: EVENT, kind: 'event', title: 'Riunione con il mentor', data: { date: av.addDays(monday, 3), start: 600, end: 660, participants: [ME, OTHER] } }));
    await visit(TEAM);
    assert.match(bestCard(), /Nessuna delle persone scelte ha segnato i suoi impegni per questa settimana\./);
  });
});

describe('aggiornamento dal vivo degli eventi', () => {
  it('la vista della squadra si ridisegna quando un evento nasce, cambia o va nel cestino', async () => {
    mine({ busy: {} });
    await visit(TEAM);
    await nextWeek();
    assert.equal(text(cell(2, 18)), '1/1');
    event(EVENT, 2);
    assert.equal(text(cell(2, 18)), '0/1');
    event(EVENT, 2, { start: 1140, end: 1200 }, { version: 2 });
    assert.equal(text(cell(2, 18)), '1/1');
    assert.equal(text(cell(2, 19)), '0/1');
    event(EVENT, 2, { start: 1140, end: 1200 }, { version: 3, deleted_at: '2026-10-20T10:00:00Z' });
    assert.equal(text(cell(2, 19)), '1/1');
  });

  it('i miei impegni non si ridisegnano per un evento', async () => {
    mine({ busy: {} });
    await visit(MINE_VIEW);
    const grid = outlet.querySelector('.av-edit');
    event(EVENT, 2);
    assert.equal(outlet.querySelector('.av-edit'), grid);
  });
});

describe('«Fissa qui» negli orari della squadra', () => {
  it('ogni orario migliore porta al nuovo evento con giorno, ore e le persone scelte', async () => {
    mine({ busy: { ...everyDay(av.HOURS), mer: [], gio: [9, 10] } });
    bruno({ busy: { ...everyDay(av.HOURS), mer: [], gio: [] } });
    await visit(TEAM);
    await nextWeek();
    const [wednesday, thursday] = [av.addDays(next, 2), av.addDays(next, 3)];
    const items = [...outlet.querySelectorAll('.av-best li')];
    assert.deepEqual(
      items.map((li) => scheduleLinks(li).map((a) => a.getAttribute('href'))),
      [[newEvent(wednesday, 8, 22)], [newEvent(thursday, 8, 9)], [newEvent(thursday, 11, 22)]],
    );
    assert.equal(scheduleLinks(items[0])[0].getAttribute('aria-label'), `Fissa qui: ${av.slotLabel(wednesday, 8, 22)}`);
  });

  it('il dettaglio di un\'ora futura porta al nuovo evento per quell\'ora', async () => {
    mine({ busy: {} });
    await visit(TEAM);
    await nextWeek();
    assert.equal(scheduleLinks(outlet.querySelector('.av-detail')).length, 0, 'prima di toccare un\'ora non c\'è');
    cell(3, 9).click();
    const [link] = scheduleLinks(outlet.querySelector('.av-detail'));
    assert.equal(link.getAttribute('href'), newEvent(av.addDays(next, 3), 9, 10));
    assert.equal(link.getAttribute('aria-label'), `Fissa qui: ${av.slotLabel(av.addDays(next, 3), 9, 10)}`);
    cell(6, 21).click();
    assert.equal(scheduleLinks(outlet.querySelector('.av-detail'))[0].getAttribute('href'), newEvent(av.addDays(next, 6), 21, 22));
  });

  it('il dettaglio di un\'ora piena di eventi porta comunque al nuovo evento', async () => {
    mine({ busy: {} });
    event(EVENT, 2);
    await visit(TEAM);
    await nextWeek();
    cell(2, 18).click();
    assert.equal(scheduleLinks(outlet.querySelector('.av-detail'))[0].getAttribute('href'), newEvent(av.addDays(next, 2), 18, 19));
  });

  for (const [role, shown] of [
    ['admin', true],
    ['member', true],
    ['advisor', false],
  ]) {
    it(`per chi ha il ruolo ${role} i collegamenti «Fissa qui» ${shown ? 'ci sono' : 'non ci sono'}`, async () => {
      asRole(role);
      mine({ busy: {} });
      bruno({ busy: {} });
      await visit(TEAM);
      await nextWeek();
      assert.equal(outlet.querySelectorAll('.av-best li').length > 0, true);
      assert.equal(scheduleLinks(outlet.querySelector('.av-best-card')).length, shown ? outlet.querySelectorAll('.av-best li').length : 0);
      cell(2, 18).click();
      assert.equal(scheduleLinks(outlet.querySelector('.av-detail')).length, shown ? 1 : 0);
    });
  }

  it('un\'ora già cominciata non ha «Fissa qui», quella dopo sì', async () => {
    // Wednesday 9 December 2026, 12:30 on this computer's clock.
    mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 9, 12, 30).getTime() });
    mine({ busy: {} });
    bruno({ busy: {} });
    await visit(TEAM);
    const wednesday = '2026-12-09';
    for (const [day, hour, shown] of [
      [0, 21, false],
      [2, 11, false],
      [2, 12, false],
      [2, 13, true],
      [6, 8, true],
    ]) {
      cell(day, hour).click();
      const links = scheduleLinks(outlet.querySelector('.av-detail'));
      assert.equal(links.length, shown ? 1 : 0, `giorno ${day} alle ${hour}`);
    }
    cell(2, 13).click();
    assert.equal(scheduleLinks(outlet.querySelector('.av-detail'))[0].getAttribute('href'), newEvent(wednesday, 13, 14));
    // The best times never start in the past: the first one begins at 13 on Wednesday.
    assert.equal(scheduleLinks(outlet.querySelector('.av-best-card'))[0].getAttribute('href'), newEvent(wednesday, 13, 22));
  });
});

describe('i miei impegni e l\'Agenda', () => {
  it('una riga ricorda che gli eventi con un nome stanno nell\'Agenda', async () => {
    await visit(MINE_VIEW);
    const link = byText(outlet, 'a', 'Vai all\'Agenda');
    assert.equal(link.getAttribute('href'), '#/squadra/agenda');
    assert.match(text(link.parentElement), /Qui le ore restano senza nome\. Un evento con un titolo, che vede tutto il progetto, va nell'Agenda\. Vai all'Agenda/);
  });

  it('la riga non compare negli orari della squadra', async () => {
    await visit(TEAM);
    assert.equal(byText(outlet, 'a', 'Vai all\'Agenda'), null);
  });
});

describe('chi deve esserci, condiviso con l\'Agenda', () => {
  it('chosenMemberIds segue la scelta fatta nella pagina, su questo dispositivo', async () => {
    assert.deepEqual(whoCounts.chosenMemberIds(), [ME, OTHER], 'admin e membri contano, gli advisor no');
    await visit(TEAM);
    [...outlet.querySelectorAll('.av-person')].find((b) => /Chiara/.test(text(b))).click();
    [...outlet.querySelectorAll('.av-person')].find((b) => /Bruno/.test(text(b))).click();
    assert.deepEqual(whoCounts.chosenMemberIds(), [ME, ADVISOR]);
    assert.deepEqual(JSON.parse(localStorage.getItem(CHOICE_KEY)), { on: [ADVISOR], off: [OTHER] });
  });

  it('una scelta salvata male conta come nessuna scelta', () => {
    localStorage.setItem(CHOICE_KEY, JSON.stringify({ on: ['non-un-id', 7], off: 'tutti' }));
    assert.deepEqual(whoCounts.loadChoice(), { on: [], off: [] });
    assert.deepEqual(whoCounts.chosenMemberIds(), [ME, OTHER]);
  });
});
