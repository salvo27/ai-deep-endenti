import { describe, it, before, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom, flush, text, byText } from '../setup/dom.mjs';
import { ADVISOR, ME, OTHER, PROJECT, item, members } from '../setup/fixtures.mjs';

// The calendar of the Agenda tab: Settimana, Mese, Giorno and Elenco, the period shown, the grid of the hours with the
// events side by side, the month grid, new events picked on the grid, the window of an event and its colours.
// Time stands still on Thursday 10 December 2026 at 10:00 in Italy (09:00 UTC), whatever the zone of the computer.
let api;
let store;
let router;
let app;
let original;
let outlet;

const NOW = new Date(Date.UTC(2026, 11, 10, 9, 0, 0));
const TODAY = '2026-12-10';
const BASE = '#/squadra/agenda';
const at = (params) => `${BASE}?${params}`;
const WEEK = ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13'];
// Where the tests put the top of a day column on the screen: 1 pixel a minute, as if measured by the browser.
const TOP = 100;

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
  store.setProject({ id: PROJECT, name: 'Alfa', role: 'admin' });
  store.setMembers(members());
  localStorage.clear();
  api.listRevisions = async () => [];
  api.itemHistory = async () => [];
  api.listComments = async () => [];
  document.body.querySelectorAll('dialog').forEach((d) => d.remove());
  outlet = document.createElement('main');
  document.body.append(outlet);
  await router.startRouter(outlet, { fallback: app.notFoundView });
});

afterEach(async () => {
  router.stopRouter();
  Object.assign(api, original);
  outlet.remove();
  document.body.querySelectorAll('dialog').forEach((d) => d.remove());
  delete window.matchMedia;
  mock.timers.reset();
  history.replaceState(null, '', '#/');
  await flush(2);
});

async function visit(hash) {
  await router.render(hash);
  await flush(5);
  return text(outlet);
}

const event = (id, title, data, over = {}) => item({ id, kind: 'event', title, data, ...over });
const add = (...rows) => rows.forEach((row) => store.applyItem(row));
// This evening's team meeting, Bruno's exam tomorrow morning, a fair from Saturday to Monday.
const teamEvent = (over) =>
  event(ID.team, 'Riunione con il mentor', { date: TODAY, start: 1080, end: 1140, participants: [ME, OTHER], place: 'https://meet.example.com/alfa' }, over);
const singleEvent = (over) =>
  event(ID.single, 'Esame di Analisi', { date: '2026-12-11', start: 540, end: 720, participants: [OTHER], place: 'Aula 3' }, { created_by: OTHER, updated_by: OTHER, ...over });
const daysEvent = (over) => event(ID.days, 'Fiera di settore', { date: '2026-12-12', end_date: '2026-12-14', participants: [ME, ADVISOR] }, over);
const sample = () => add(teamEvent(), singleEvent(), daysEvent());
const asRole = (role) => store.setMembers(members().map((m) => (m.user_id === ME ? { ...m, role } : m)));
const colorOf = (user, color) => store.setMembers(members().map((m) => (m.user_id === user ? { ...m, color } : m)));

// A phone or a computer, as the page asks the browser; undefined is a browser without matchMedia.
function screen(phone) {
  const asked = [];
  window.matchMedia = (query) => {
    asked.push(query);
    return { matches: phone && query === '(max-width: 720px)', media: query, addEventListener() {}, removeEventListener() {} };
  };
  return asked;
}

const shownView = () => outlet.querySelector('.ag-view')?.dataset.view;
const modeTabs = () => [...outlet.querySelectorAll('nav.ag-modes .tab')];
const filterTabs = () => [...outlet.querySelectorAll('nav.ag-filter .tab')];
const navLink = (which) => outlet.querySelector(`.ag-nav .ag-${which}`);
const period = () => text(outlet.querySelector('.ag-period'));
const column = (date) => outlet.querySelector(`.ag-col[data-date="${date}"]`);
const block = (id, root = outlet) => root.querySelector(`.ag-block[data-event="${id}"]`);
const bar = (id) => outlet.querySelector(`.ag-bar[data-event="${id}"]`);
const slot = (date, hour) => column(date)?.querySelector(`.ag-slot[data-hour="${hour}"]`) ?? null;
const vars = (el, ...names) => names.map((name) => el.style.getPropertyValue(`--${name}`));
const shownEvents = () => [...new Set([...outlet.querySelectorAll('[data-event]')].map((el) => el.dataset.event))];
const listedEvents = () => [...new Set([...outlet.querySelectorAll('.ag-days .item-link')].map((a) => a.getAttribute('href').split('/').pop()))];
const dialog = () => document.querySelector('dialog.ag-dialog-window');
// What a person reads, without the initials of the avatars.
function plain(el) {
  const copy = el.cloneNode(true);
  copy.querySelectorAll('.avatar').forEach((avatar) => avatar.remove());
  return text(copy);
}
// The rows of the window: a list (the participants) reads as names separated by commas.
const value = (dd) => (dd.querySelector('li') ? [...dd.querySelectorAll('li')].map(plain).join(', ') : plain(dd));
function fields(root) {
  const terms = [...root.querySelectorAll('.ag-dialog-fields dt')];
  return terms.map((dt) => [text(dt), value(dt.nextElementSibling)]);
}

// The browser measures a day column: in these tests 1440 pixels tall from TOP, so one pixel is one minute.
function measure(date) {
  const col = column(date);
  col.getBoundingClientRect = () => ({ top: TOP, bottom: TOP + 1440, height: 1440, left: 0, right: 100, width: 100, x: 0, y: TOP });
  return col;
}
function pointer(type, target, { minute = 0, pointerType = 'mouse', button = 0, buttons = 1, ctrlKey = false, pointerId = 1 } = {}) {
  const Ctor = window.PointerEvent || window.MouseEvent;
  target.dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true, button, buttons, ctrlKey, clientY: TOP + minute, pointerType, pointerId }));
}
// A click from the keyboard has detail 0; one of a mouse or a finger says how many clicks and where.
function click(target, { detail = 0, minute = 0 } = {}) {
  target.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, detail, clientY: TOP + minute }));
}
function keydown(target, key) {
  const ev = new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  target.dispatchEvent(ev);
  return ev;
}
const newEvent = (date, from, to) => `#/nuovo/event?data=${date}&dalle=${from}&alle=${to}`;

describe('vista del calendario all apertura', () => {
  it('senza modo nell indirizzo, su un computer si apre la Settimana', async () => {
    const asked = screen(false);
    await visit(BASE);
    assert.equal(shownView(), 'settimana');
    assert.deepEqual(asked, ['(max-width: 720px)']);
    assert.equal(text(outlet.querySelector('nav.ag-modes .is-active')), 'Settimana');
  });

  it('senza modo nell indirizzo, su un telefono si apre l Elenco', async () => {
    screen(true);
    await visit(BASE);
    assert.equal(shownView(), 'elenco');
    assert.equal(text(outlet.querySelector('nav.ag-modes .is-active')), 'Elenco');
  });

  it('un browser senza matchMedia conta come un computer', async () => {
    await visit(BASE);
    assert.equal(shownView(), 'settimana');
  });

  for (const [modo, phone] of [
    ['settimana', true],
    ['mese', true],
    ['giorno', false],
    ['elenco', false],
  ]) {
    it(`con modo=${modo} si apre quella vista anche su un ${phone ? 'telefono' : 'computer'}`, async () => {
      screen(phone);
      await visit(at(`modo=${modo}`));
      assert.equal(shownView(), modo);
      assert.equal(outlet.querySelector('nav.ag-modes .is-active').getAttribute('aria-current'), 'page');
    });
  }

  for (const modo of ['anno', 'SETTIMANA', '']) {
    it(`un modo sconosciuto («${modo}») vale come se mancasse`, async () => {
      screen(true);
      await visit(at(`modo=${modo}`));
      assert.equal(shownView(), 'elenco');
    });
  }
});

describe('scelta della vista e del filtro', () => {
  it('le quattro viste sono link Settimana, Mese, Giorno, Elenco che tengono vista e data', async () => {
    await visit(at('vista=miei&modo=mese&data=2026-12-20'));
    const nav = outlet.querySelector('nav.ag-modes');
    assert.equal(nav.getAttribute('aria-label'), 'Formato del calendario');
    assert.deepEqual(modeTabs().map(text), ['Settimana', 'Mese', 'Giorno', 'Elenco']);
    assert.deepEqual(
      modeTabs().map((a) => a.getAttribute('href')),
      ['settimana', 'mese', 'giorno', 'elenco'].map((modo) => at(`vista=miei&modo=${modo}&data=2026-12-20`)),
    );
    assert.ok(modeTabs().every((a) => a.hasAttribute('data-replace')));
    assert.equal(text(nav.querySelector('.is-active')), 'Mese');
  });

  it('Tutti e Solo i miei tengono modo e data', async () => {
    await visit(at('modo=giorno&data=2026-12-20'));
    const nav = outlet.querySelector('nav.ag-filter');
    assert.equal(nav.getAttribute('aria-label'), 'Vista');
    assert.deepEqual(filterTabs().map(text), ['Tutti', 'Solo i miei']);
    assert.deepEqual(filterTabs().map((a) => a.getAttribute('href')), [at('modo=giorno&data=2026-12-20'), at('vista=miei&modo=giorno&data=2026-12-20')]);
    assert.ok(filterTabs().every((a) => a.hasAttribute('data-replace')));
  });

  it('senza modo né data nell indirizzo i link non li aggiungono', async () => {
    await visit(at('vista=miei'));
    assert.deepEqual(filterTabs().map((a) => a.getAttribute('href')), [BASE, at('vista=miei')]);
    assert.equal(navLink('today').getAttribute('href'), at('vista=miei'));
    assert.equal(navLink('next').getAttribute('href'), at('vista=miei&data=2026-12-17'));
  });

  for (const data of ['ieri', '2026-02-30', '2026-12-1', '']) {
    it(`una data non valida («${data}») vale oggi e i link non la ripetono`, async () => {
      await visit(at(`modo=settimana&data=${data}`));
      assert.deepEqual([...outlet.querySelectorAll('.ag-col')].map((col) => col.dataset.date), WEEK);
      assert.equal(modeTabs()[1].getAttribute('href'), at('modo=mese'));
    });
  }

  it('cambiare vista sostituisce la voce della cronologia e mostra la nuova vista', async () => {
    await visit(at('modo=settimana&data=2026-12-20'));
    const length = history.length;
    modeTabs()[1].click();
    await flush(5);
    assert.equal(location.hash, at('modo=mese&data=2026-12-20'));
    assert.equal(history.length, length);
    assert.equal(shownView(), 'mese');
  });

  it('dopo il cambio di vista il focus resta sul link premuto', async () => {
    await visit(at('modo=settimana'));
    const link = modeTabs()[2];
    link.focus();
    link.click();
    await flush(5);
    assert.equal(shownView(), 'giorno');
    assert.equal(text(document.activeElement), 'Giorno');
    assert.ok(outlet.contains(document.activeElement));
  });

  // [telefono, indirizzo, vista già aperta]: senza modo la vista scelta dallo schermo punta all indirizzo di adesso.
  for (const [phone, hash, active] of [
    [false, BASE, 'Settimana'],
    [true, BASE, 'Elenco'],
    [false, at('vista=miei&data=2026-12-20'), 'Settimana'],
  ]) {
    it(`senza modo in ${hash} la vista già aperta (${active}) punta all indirizzo di adesso e non ridisegna la pagina`, async () => {
      screen(phone);
      history.replaceState(null, '', hash);
      await visit(hash);
      const tab = outlet.querySelector('nav.ag-modes .is-active');
      assert.equal(text(tab), active);
      assert.equal(tab.getAttribute('href'), hash);
      const before = outlet.querySelector('.ag-view');
      tab.click();
      await flush(5);
      assert.equal(location.hash, hash);
      assert.equal(outlet.querySelector('.ag-view'), before, 'la pagina non è stata ridisegnata');
    });
  }
});

describe('focus quando un link cambia vista o periodo', () => {
  // [cosa si preme, indirizzo, il link, giorno che si apre nel Giorno]
  for (const [name, hash, find, day] of [
    ['l intestazione di sabato nella Settimana', at('modo=settimana'), () => outlet.querySelector('a.ag-colhead[data-date="2026-12-12"]'), '2026-12-12'],
    ['il numero del 15 nel Mese', at('modo=mese'), () => outlet.querySelector('td[data-date="2026-12-15"] .ag-daynum'), '2026-12-15'],
    ['«+N altri» del 15 nel Mese', at('modo=mese'), () => outlet.querySelector('td[data-date="2026-12-15"] .ag-more'), '2026-12-15'],
  ]) {
    it(`premendo ${name} il Giorno si apre col focus sul periodo mostrato, non sulla pagina intera`, async () => {
      add(...Array.from({ length: 5 }, (_, i) => event(extraId(i + 1), `Evento ${i + 1}`, { date: '2026-12-15', start: 540 + i * 15, end: 600 + i * 15, participants: [ME] })));
      await visit(hash);
      const link = find();
      link.focus();
      link.click();
      await flush(5);
      assert.equal(location.hash, at(`modo=giorno&data=${day}`));
      assert.ok(outlet.contains(document.activeElement), 'il focus è rimasto nella pagina');
      assert.equal(document.activeElement, outlet.querySelector('.ag-period'));
      assert.equal(document.activeElement.getAttribute('tabindex'), '-1');
    });
  }

  for (const key of ['ctrlKey', 'metaKey', 'shiftKey', 'altKey']) {
    it(`un clic con ${key} (si apre in un altra scheda) non decide il focus della prossima apertura dell agenda`, async () => {
      await visit(at('modo=settimana'));
      // The browser opens the link elsewhere and this page stays: here nothing follows the link.
      const stay = (event) => event.preventDefault();
      window.addEventListener('click', stay);
      try {
        modeTabs()[1].dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0, [key]: true }));
        await flush(5);
        assert.equal(shownView(), 'settimana', 'questa pagina resta com era');
      } finally {
        window.removeEventListener('click', stay);
      }
      await visit(at('modo=giorno'));
      assert.ok(!outlet.contains(document.activeElement), 'nessun link della pagina nuova ha il focus');
    });
  }
});

describe('navigazione ‹ Oggi › e periodo mostrato', () => {
  // [modo, data, periodo, data del periodo prima, data del periodo dopo]
  for (const [modo, data, label, prev, next] of [
    ['settimana', TODAY, '7 dic - 13 dic 2026', '2026-12-03', '2026-12-17'],
    ['settimana', '2026-12-30', '28 dic 2026 - 3 gen 2027', '2026-12-23', '2027-01-06'],
    ['settimana', '2027-03-28', '22 mar - 28 mar 2027', '2027-03-21', '2027-04-04'],
    ['giorno', TODAY, 'giovedì 10 dicembre 2026', '2026-12-09', '2026-12-11'],
    ['giorno', '2027-01-01', 'venerdì 1 gennaio 2027', '2026-12-31', '2027-01-02'],
    ['mese', TODAY, 'dicembre 2026', '2026-11-01', '2027-01-01'],
    ['mese', '2027-01-31', 'gennaio 2027', '2026-12-01', '2027-02-01'],
    ['elenco', TODAY, '10 dic 2026 - 6 gen 2027', '2026-11-12', '2027-01-07'],
    ['elenco', '2027-02-01', '1 feb - 28 feb 2027', '2027-01-04', '2027-03-01'],
  ]) {
    it(`${modo} del ${data}: «${label}», indietro al ${prev}, avanti al ${next}`, async () => {
      await visit(at(`modo=${modo}&data=${data}`));
      assert.equal(period(), label);
      assert.equal(navLink('prev').getAttribute('href'), at(`modo=${modo}&data=${prev}`));
      assert.equal(navLink('next').getAttribute('href'), at(`modo=${modo}&data=${next}`));
      assert.equal(navLink('today').getAttribute('href'), at(`modo=${modo}`));
      assert.equal(text(navLink('today')), 'Oggi');
      assert.ok([navLink('prev'), navLink('today'), navLink('next')].every((a) => a.hasAttribute('data-replace')));
    });
  }

  for (const [modo, prev, next] of [
    ['settimana', 'Settimana precedente', 'Settimana successiva'],
    ['mese', 'Mese precedente', 'Mese successivo'],
    ['giorno', 'Giorno precedente', 'Giorno successivo'],
    ['elenco', '28 giorni precedenti', '28 giorni successivi'],
  ]) {
    it(`in ${modo} le frecce dicono «${prev}» e «${next}»`, async () => {
      await visit(at(`modo=${modo}`));
      assert.equal(navLink('prev').getAttribute('aria-label'), prev);
      assert.equal(navLink('next').getAttribute('aria-label'), next);
      assert.equal(text(navLink('prev')), '‹');
      assert.equal(text(navLink('next')), '›');
      assert.equal(outlet.querySelector('.ag-nav').getAttribute('aria-label'), 'Periodo mostrato');
    });
  }

  it('la freccia avanti porta alla settimana dopo, Oggi riporta a questa, e il focus resta sul link', async () => {
    await visit(at('modo=settimana'));
    const length = history.length;
    navLink('next').focus();
    navLink('next').click();
    await flush(5);
    assert.equal(location.hash, at('modo=settimana&data=2026-12-17'));
    assert.equal(period(), '14 dic - 20 dic 2026');
    assert.ok(document.activeElement.classList.contains('ag-next'));
    navLink('today').click();
    await flush(5);
    assert.equal(location.hash, at('modo=settimana'));
    assert.equal(period(), '7 dic - 13 dic 2026');
    assert.equal(history.length, length);
  });
});

describe('Settimana e Giorno: griglia delle ore', () => {
  it('la settimana ha una colonna per giorno da lunedì a domenica e 24 ore', async () => {
    await visit(at('modo=settimana'));
    assert.deepEqual([...outlet.querySelectorAll('.ag-col')].map((col) => col.dataset.date), WEEK);
    assert.deepEqual([...outlet.querySelectorAll('.ag-colhead')].map(text), ['lun 7', 'mar 8', 'mer 9', 'gio 10', 'ven 11', 'sab 12', 'dom 13']);
    const hours = [...outlet.querySelectorAll('.ag-hour')];
    assert.equal(hours.length, 24);
    assert.deepEqual(hours.slice(8, 10).map(text), ['8:00', '9:00']);
  });

  it('le intestazioni dei giorni portano a quel giorno nella vista Giorno, tenendo il filtro', async () => {
    await visit(at('vista=miei&modo=settimana'));
    const heads = [...outlet.querySelectorAll('a.ag-colhead')];
    assert.deepEqual(heads.map((a) => a.getAttribute('href')), WEEK.map((date) => at(`vista=miei&modo=giorno&data=${date}`)));
    assert.ok(heads.every((a) => a.hasAttribute('data-replace')));
    assert.equal(heads[3].getAttribute('aria-label'), 'Giovedì 10 dic');
  });

  it('oggi ha colonna e intestazione evidenziate, gli altri giorni no', async () => {
    await visit(at('modo=settimana'));
    assert.deepEqual([...outlet.querySelectorAll('.ag-col.is-today')].map((col) => col.dataset.date), [TODAY]);
    const heads = [...outlet.querySelectorAll('.ag-colhead.is-today')];
    assert.deepEqual(heads.map(text), ['gio 10']);
    assert.equal(heads[0].getAttribute('aria-current'), 'date');
    assert.equal(outlet.querySelectorAll('[aria-current="date"]').length, 1);
  });

  it('il Giorno ha una sola colonna, con l intestazione che non è un link', async () => {
    sample();
    await visit(at('modo=giorno&data=2026-12-11'));
    assert.deepEqual([...outlet.querySelectorAll('.ag-col')].map((col) => col.dataset.date), ['2026-12-11']);
    assert.equal(outlet.querySelector('a.ag-colhead'), null);
    assert.equal(text(outlet.querySelector('.ag-colhead')), 'ven 11');
    assert.deepEqual(shownEvents(), [ID.single]);
  });

  it('si apre già scorsa alle 8:00', async () => {
    await visit(at('modo=settimana'));
    assert.equal(outlet.querySelector('.ag-scroll').scrollTop, 8 * 60);
  });

  // [inizio, fine] in minuti: il blocco parte dall inizio ed è alto quanto dura, un pixel al minuto nella griglia.
  for (const [start, end] of [
    [0, 15],
    [540, 720],
    [1080, 1140],
    [1425, 1440],
  ]) {
    it(`un evento dalle ${start} alle ${end} (minuti) sta a --start ${start} con --len ${end - start}`, async () => {
      add(event(extraId(1), 'Prova', { date: TODAY, start, end, participants: [ME] }));
      await visit(at('modo=settimana'));
      const el = block(extraId(1), column(TODAY));
      assert.ok(el, 'il blocco è nella colonna del suo giorno');
      assert.deepEqual(vars(el, 'start', 'len', 'lane', 'lanes'), [String(start), String(end - start), '0', '1']);
    });
  }

  it('un evento breve mostra l ora di inizio, uno lungo l orario intero, ed entrambi il titolo', async () => {
    add(
      event(extraId(1), 'Caffè', { date: TODAY, start: 480, end: 510, participants: [ME] }),
      event(extraId(2), 'Studio', { date: TODAY, start: 600, end: 645, participants: [ME] }),
    );
    await visit(at('modo=settimana'));
    assert.ok(block(extraId(1)).classList.contains('is-short'));
    assert.equal(text(block(extraId(1))), '08:00 Caffè');
    assert.ok(!block(extraId(2)).classList.contains('is-short'));
    assert.equal(text(block(extraId(2))), '10:00-10:45 Studio');
  });

  it('gli eventi che si sovrappongono stanno affiancati, quello che comincia quando un altro finisce no', async () => {
    add(
      event(extraId(1), 'A', { date: TODAY, start: 540, end: 660, participants: [ME] }),
      event(extraId(2), 'B', { date: TODAY, start: 600, end: 720, participants: [ME] }),
      event(extraId(3), 'C', { date: TODAY, start: 660, end: 720, participants: [ME] }),
      event(extraId(4), 'D', { date: TODAY, start: 780, end: 840, participants: [ME] }),
    );
    await visit(at('modo=settimana'));
    assert.deepEqual([1, 2, 3, 4].map((n) => vars(block(extraId(n)), 'lane', 'lanes')), [['0', '2'], ['1', '2'], ['0', '2'], ['0', '1']]);
  });

  it('tre eventi alla stessa ora prendono un terzo della colonna ciascuno', async () => {
    add(...[1, 2, 3].map((n) => event(extraId(n), `Evento ${n}`, { date: TODAY, start: 540, end: 600, participants: [ME] })));
    await visit(at('modo=giorno'));
    assert.deepEqual([1, 2, 3].map((n) => vars(block(extraId(n)), 'lane', 'lanes')), [['0', '3'], ['1', '3'], ['2', '3']]);
  });

  it('gli eventi di tutto il giorno stanno nella fascia in alto, segnati se continuano dopo', async () => {
    sample();
    await visit(at('modo=settimana'));
    const el = bar(ID.days);
    assert.ok(outlet.querySelector('.ag-band').contains(el));
    assert.deepEqual(vars(el, 'col', 'span', 'row'), ['7', '2', '1']);
    assert.ok(el.classList.contains('is-after'));
    assert.ok(!el.classList.contains('is-before'));
    assert.equal(text(el), 'Fiera di settore');
    assert.equal(block(ID.days), null, 'non è un blocco orario');
    assert.equal(bar(ID.team), null, 'un evento con orario non è nella fascia');
  });

  it('un evento cominciato la settimana prima è segnato all inizio della fascia', async () => {
    add(event(extraId(1), 'Ritiro', { date: '2026-12-05', end_date: '2026-12-08', participants: [ME] }));
    await visit(at('modo=settimana'));
    assert.deepEqual(vars(bar(extraId(1)), 'col', 'span', 'row'), ['2', '2', '1']);
    assert.ok(bar(extraId(1)).classList.contains('is-before'));
    assert.ok(!bar(extraId(1)).classList.contains('is-after'));
  });

  it('due eventi di tutto il giorno che si sovrappongono vanno su due righe, il terzo torna sulla prima', async () => {
    add(
      event(extraId(1), 'Lungo', { date: '2026-12-07', end_date: '2026-12-09', participants: [ME] }),
      event(extraId(2), 'Breve', { date: '2026-12-08', participants: [ME] }),
      event(extraId(3), 'Dopo', { date: TODAY, participants: [ME] }),
    );
    await visit(at('modo=settimana'));
    assert.deepEqual([1, 2, 3].map((n) => vars(bar(extraId(n)), 'col', 'span', 'row')), [['2', '3', '1'], ['3', '1', '2'], ['5', '1', '1']]);
  });

  // The empty cell on the left of the band, under which the bars slide on a phone, is as tall as all its rows.
  for (const rows of [1, 2, 3]) {
    it(`con ${rows} ${rows === 1 ? 'riga' : 'righe'} nella fascia la sua colonna di sinistra le copre tutte`, async () => {
      add(...Array.from({ length: rows }, (_, i) => event(extraId(i + 1), `Ferie ${i + 1}`, { date: '2026-12-07', end_date: '2026-12-09', participants: [ME] })));
      await visit(at('modo=settimana'));
      const band = outlet.querySelector('.ag-band');
      assert.equal(band.style.getPropertyValue('--rows'), String(rows));
      assert.equal(band.querySelectorAll(':scope > .ag-gutter').length, 1);
    });
  }

  it('lo spazio che le intestazioni fisse lasciano in cima a quello che prende il focus segue la loro altezza', async () => {
    const real = Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, 'offsetHeight');
    let height = 99;
    Object.defineProperty(window.HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get() {
        return this.classList.contains('ag-top') ? height : 0;
      },
    });
    try {
      sample();
      await visit(at('modo=settimana'));
      const scroller = outlet.querySelector('.ag-scroll');
      assert.equal(scroller.style.getPropertyValue('--ag-top-h'), '99px');
      height = 120;
      slot(TODAY, 8).focus();
      assert.equal(scroller.style.getPropertyValue('--ag-top-h'), '120px');
    } finally {
      Object.defineProperty(window.HTMLElement.prototype, 'offsetHeight', real);
    }
  });

  it('nel Giorno un evento di più giorni prende la sola colonna ed è segnato da tutte e due le parti', async () => {
    sample();
    await visit(at('modo=giorno&data=2026-12-13'));
    assert.deepEqual(vars(bar(ID.days), 'col', 'span', 'row'), ['2', '1', '1']);
    assert.ok(bar(ID.days).classList.contains('is-before'));
    assert.ok(bar(ID.days).classList.contains('is-after'));
  });

  it('senza eventi di tutto il giorno la fascia non c è', async () => {
    add(teamEvent());
    await visit(at('modo=settimana'));
    assert.equal(outlet.querySelector('.ag-band'), null);
  });
});

describe('linea dell ora attuale', () => {
  for (const [hash, shown] of [
    ['modo=settimana', true],
    [`modo=settimana&data=${TODAY}`, true],
    ['modo=settimana&data=2026-12-13', true],
    ['modo=settimana&data=2026-12-17', false],
    ['modo=settimana&data=2026-12-03', false],
    ['modo=giorno', true],
    ['modo=giorno&data=2026-12-11', false],
    ['modo=giorno&data=2026-12-09', false],
    ['modo=mese', false],
    ['modo=elenco', false],
  ]) {
    it(`con ${hash} la linea ${shown ? 'c è, solo nella colonna di oggi, alle 10:00' : 'non c è'}`, async () => {
      await visit(at(hash));
      const lines = [...outlet.querySelectorAll('.ag-now')];
      assert.equal(lines.length, shown ? 1 : 0);
      if (!shown) return;
      assert.equal(lines[0].closest('.ag-col').dataset.date, TODAY);
      assert.equal(lines[0].style.getPropertyValue('--now'), '600');
      assert.equal(lines[0].getAttribute('aria-hidden'), 'true');
    });
  }

  for (const zone of ['America/Los_Angeles', 'Asia/Tokyo', 'UTC']) {
    it(`con il dispositivo nel fuso ${zone} oggi e l ora sono quelli italiani`, async () => {
      const tz = process.env.TZ;
      process.env.TZ = zone;
      mock.timers.setTime(Date.UTC(2026, 11, 10, 23, 30));
      try {
        await visit(at('modo=settimana'));
        const line = outlet.querySelector('.ag-now');
        assert.equal(line.closest('.ag-col').dataset.date, '2026-12-11', 'in Italia è già venerdì');
        assert.equal(line.style.getPropertyValue('--now'), '30');
        assert.deepEqual([...outlet.querySelectorAll('.ag-col.is-today')].map((col) => col.dataset.date), ['2026-12-11']);
      } finally {
        if (tz === undefined) delete process.env.TZ;
        else process.env.TZ = tz;
      }
    });
  }

  it('ogni minuto la linea si sposta, a mezzanotte oggi passa a venerdì, e uscendo si ferma', async () => {
    mock.timers.reset();
    mock.timers.enable({ apis: ['Date', 'setTimeout'], now: NOW });
    await router.render(at('modo=settimana'));
    const line = () => outlet.querySelector('.ag-now');
    assert.equal(line().style.getPropertyValue('--now'), '600');
    mock.timers.tick(61e3);
    assert.equal(line().style.getPropertyValue('--now'), '601');
    mock.timers.tick((13 * 60 + 58) * 60e3);
    assert.equal(line().style.getPropertyValue('--now'), '1439');
    assert.equal(line().closest('.ag-col').dataset.date, TODAY);
    mock.timers.tick(60e3);
    assert.equal(line().closest('.ag-col').dataset.date, '2026-12-11');
    assert.equal(line().style.getPropertyValue('--now'), '0');
    assert.deepEqual([...outlet.querySelectorAll('.ag-col.is-today')].map((col) => col.dataset.date), ['2026-12-11']);
    await router.render('#/squadra/canvas');
    mock.timers.tick(24 * 3600e3);
    assert.equal(outlet.querySelector('.ag-col'), null);
  });
});

describe('Mese', () => {
  it('è una griglia di 6 settimane da lunedì, con i giorni degli altri mesi attenuati e oggi evidenziato', async () => {
    await visit(at('modo=mese'));
    const table = outlet.querySelector('table.ag-month');
    assert.deepEqual([...table.querySelectorAll('thead th')].map(text), ['lun', 'mar', 'mer', 'gio', 'ven', 'sab', 'dom']);
    const rows = [...table.querySelectorAll('tbody tr')];
    assert.equal(rows.length, 6);
    assert.ok(rows.every((tr) => tr.querySelectorAll('td').length === 7));
    const cells = [...table.querySelectorAll('td')];
    assert.equal(cells[0].dataset.date, '2026-11-30');
    assert.equal(cells[41].dataset.date, '2027-01-10');
    assert.equal(cells.filter((td) => td.classList.contains('is-out')).length, 11);
    assert.deepEqual(cells.filter((td) => td.classList.contains('is-today')).map((td) => td.dataset.date), [TODAY]);
    assert.equal(text(cells[0].querySelector('.ag-daynum')), '30');
  });

  it('un mese che comincia di lunedì parte dal suo primo giorno', async () => {
    await visit(at('modo=mese&data=2027-02-14'));
    const cells = [...outlet.querySelectorAll('table.ag-month td')];
    assert.equal(cells[0].dataset.date, '2027-02-01');
    assert.equal(cells.filter((td) => !td.classList.contains('is-out')).length, 28);
    assert.equal(outlet.querySelector('td.is-today'), null);
  });

  for (const [count, chips, more] of [
    [0, 0, null],
    [1, 1, null],
    [3, 3, null],
    [4, 3, '+1 altro'],
    [5, 3, '+2 altri'],
    [12, 3, '+9 altri'],
  ]) {
    it(`con ${count} eventi in un giorno si vedono ${chips} eventi ${more ? `e «${more}»` : 'e niente altro'}`, async () => {
      add(...Array.from({ length: count }, (_, i) => event(extraId(i + 1), `Evento ${String(i + 1).padStart(2, '0')}`, { date: '2026-12-15', start: 540 + i * 15, end: 600 + i * 15, participants: [ME] })));
      await visit(at('modo=mese'));
      const cell = outlet.querySelector('td[data-date="2026-12-15"]');
      assert.equal(cell.querySelectorAll('.ag-chip').length, chips);
      const link = cell.querySelector('.ag-more');
      assert.equal(link ? text(link) : null, more);
      if (link) {
        assert.equal(link.getAttribute('href'), at('modo=giorno&data=2026-12-15'));
        assert.ok(link.hasAttribute('data-replace'));
        assert.equal(link.getAttribute('aria-label'), count - 3 === 1 ? '+1 altro evento martedì 15 dic' : `+${count - 3} altri eventi martedì 15 dic`);
        assert.ok(link.getAttribute('aria-label').startsWith(text(link)), 'il nome comincia con quello che si legge');
      }
    });
  }

  it('gli eventi di un giorno sono in ordine: tutto il giorno, poi per ora, poi per titolo', async () => {
    add(
      event(extraId(1), 'Zeta', { date: '2026-12-15', start: 540, end: 600, participants: [ME] }),
      event(extraId(2), 'Alfa', { date: '2026-12-15', start: 540, end: 570, participants: [ME] }),
      event(extraId(3), 'Consegna', { date: '2026-12-15', participants: [ME] }),
      event(extraId(4), 'Colazione', { date: '2026-12-15', start: 480, end: 540, participants: [ME] }),
    );
    await visit(at('modo=mese'));
    const cell = outlet.querySelector('td[data-date="2026-12-15"]');
    assert.deepEqual([...cell.querySelectorAll('.ag-chip')].map(text), ['Consegna', '08:00 Colazione', '09:00 Alfa']);
    assert.equal(text(cell.querySelector('.ag-more')), '+1 altro');
  });

  it('un evento di più giorni compare in ogni giorno che copre', async () => {
    sample();
    await visit(at('modo=mese'));
    const days = [...outlet.querySelectorAll(`.ag-chip[data-event="${ID.days}"]`)].map((chip) => chip.closest('td').dataset.date);
    assert.deepEqual(days, ['2026-12-12', '2026-12-13', '2026-12-14']);
  });

  it('il numero del giorno porta a quel giorno nella vista Giorno, tenendo il filtro, senza aggiungere cronologia', async () => {
    await visit(at('vista=miei&modo=mese'));
    const link = outlet.querySelector('td[data-date="2026-12-15"] .ag-daynum');
    assert.equal(link.getAttribute('href'), at('vista=miei&modo=giorno&data=2026-12-15'));
    assert.equal(link.getAttribute('aria-label'), 'Martedì 15 dic');
    const length = history.length;
    link.click();
    await flush(5);
    assert.equal(shownView(), 'giorno');
    assert.equal(period(), 'martedì 15 dicembre 2026');
    assert.equal(history.length, length);
  });

  it('i giorni del mese dopo nella griglia portano a quel giorno', async () => {
    await visit(at('modo=mese'));
    assert.equal(outlet.querySelector('td[data-date="2027-01-02"] .ag-daynum').getAttribute('href'), at('modo=giorno&data=2027-01-02'));
  });
});

describe('nuovo evento dalla griglia', () => {
  for (const role of ['admin', 'member']) {
    it(`per chi è ${role} ogni ora di ogni giorno è un pulsante, con un solo posto nel giro del Tab`, async () => {
      asRole(role);
      await visit(at('modo=settimana'));
      assert.equal(outlet.querySelectorAll('.ag-slot').length, 7 * 24);
      assert.equal(slot(TODAY, 9).getAttribute('aria-label'), 'Nuovo evento giovedì 10 dic, 9:00-10:00');
      assert.equal(slot('2026-12-13', 23).getAttribute('aria-label'), 'Nuovo evento domenica 13 dic, 23:00-24:00');
      assert.equal(slot('2026-12-07', 0).getAttribute('aria-label'), 'Nuovo evento lunedì 7 dic, 0:00-1:00');
      const stops = [...outlet.querySelectorAll('.ag-slot[tabindex="0"]')];
      assert.deepEqual(stops, [slot(TODAY, 8)]);
    });
  }

  it('nel Giorno ci sono le 24 ore di quel giorno', async () => {
    await visit(at('modo=giorno&data=2026-12-11'));
    assert.equal(outlet.querySelectorAll('.ag-slot').length, 24);
    assert.equal(outlet.querySelector('.ag-slot[tabindex="0"]'), slot('2026-12-11', 8));
  });

  // Da tastiera: l ora del pulsante, per un ora.
  for (const [hour, from, to] of [
    [0, '0:00', '1:00'],
    [9, '9:00', '10:00'],
    [23, '23:00', '24:00'],
  ]) {
    it(`da tastiera l ora delle ${hour} apre un nuovo evento dalle ${from} alle ${to}`, async () => {
      await visit(at('modo=settimana'));
      click(slot(TODAY, hour));
      assert.equal(location.hash, newEvent(TODAY, from, to));
      await flush(5);
    });
  }

  it('le frecce spostano il focus tra le ore e tra i giorni', async () => {
    await visit(at('modo=settimana'));
    slot(TODAY, 8).focus();
    assert.ok(keydown(slot(TODAY, 8), 'ArrowDown').defaultPrevented);
    assert.equal(document.activeElement, slot(TODAY, 9));
    keydown(document.activeElement, 'ArrowRight');
    assert.equal(document.activeElement, slot('2026-12-11', 9));
    keydown(document.activeElement, 'ArrowLeft');
    keydown(document.activeElement, 'ArrowLeft');
    assert.equal(document.activeElement, slot('2026-12-09', 9));
    keydown(document.activeElement, 'ArrowUp');
    assert.equal(document.activeElement, slot('2026-12-09', 8));
    assert.deepEqual([...outlet.querySelectorAll('.ag-slot[tabindex="0"]')], [slot('2026-12-09', 8)]);
    slot('2026-12-07', 0).focus();
    assert.ok(!keydown(slot('2026-12-07', 0), 'ArrowUp').defaultPrevented, 'prima della mezzanotte non c è niente');
    assert.ok(!keydown(slot('2026-12-07', 0), 'ArrowLeft').defaultPrevented, 'prima del lunedì non c è niente');
    assert.equal(document.activeElement, slot('2026-12-07', 0));
  });

  // [minuto del clic, dalle, alle]: l inizio scende al quarto d ora, la fine un ora dopo e mai oltre le 24.
  for (const [minute, from, to] of [
    [0, '0:00', '1:00'],
    [560, '9:15', '10:15'],
    [554, '9:00', '10:00'],
    [1380, '23:00', '24:00'],
    [1430, '23:45', '24:00'],
    [1440, '23:45', '24:00'],
  ]) {
    it(`un clic del mouse al minuto ${minute} apre un nuovo evento dalle ${from} alle ${to}`, async () => {
      await visit(at('modo=settimana'));
      const col = measure(TODAY);
      const target = slot(TODAY, Math.min(23, Math.floor(minute / 60)));
      pointer('pointerdown', target, { minute });
      pointer('pointerup', target, { minute });
      click(target, { detail: 1, minute });
      assert.equal(location.hash, newEvent(TODAY, from, to));
      assert.ok(col);
      await flush(5);
    });
  }

  // [minuto dove si preme, minuto dove si lascia, dalle, alle]: ogni quarto d ora toccato, in qualunque direzione.
  for (const [down, up, from, to] of [
    [545, 650, '9:00', '11:00'],
    [650, 545, '9:00', '11:00'],
    [540, 600, '9:00', '10:15'],
    [1380, 1500, '23:00', '24:00'],
    [30, -50, '0:00', '0:45'],
  ]) {
    it(`trascinando dal minuto ${down} al ${up} si apre un nuovo evento dalle ${from} alle ${to}`, async () => {
      await visit(at('modo=settimana'));
      measure(TODAY);
      pointer('pointerdown', slot(TODAY, Math.floor(down / 60)), { minute: down });
      pointer('pointermove', document.body, { minute: (down + up) / 2 });
      pointer('pointermove', document.body, { minute: up });
      const pick = column(TODAY).querySelector('.ag-pick');
      assert.ok(pick && !pick.hidden, 'si vede la scelta mentre si trascina');
      pointer('pointerup', document.body, { minute: up });
      // The click that follows the release is part of the drag, not a new choice of one hour.
      click(slot(TODAY, Math.min(23, Math.max(0, Math.floor(up / 60)))), { detail: 1, minute: up });
      assert.equal(location.hash, newEvent(TODAY, from, to));
      await flush(5);
    });
  }

  it('mentre si trascina la scelta mostra l orario che si sta prendendo', async () => {
    await visit(at('modo=settimana'));
    measure(TODAY);
    pointer('pointerdown', slot(TODAY, 9), { minute: 545 });
    const pick = column(TODAY).querySelector('.ag-pick');
    assert.deepEqual(vars(pick, 'start', 'len'), ['540', '60']);
    pointer('pointermove', document.body, { minute: 650 });
    assert.deepEqual(vars(pick, 'start', 'len'), ['540', '120']);
    pointer('pointercancel', document.body, { minute: 650 });
    assert.ok(pick.hidden);
    assert.doesNotMatch(location.hash, /nuovo/, 'un trascinamento interrotto non apre niente');
  });

  it('il dito non trascina: lo lascia scorrere, e il tocco apre un ora dal punto toccato', async () => {
    await visit(at('modo=settimana'));
    measure(TODAY);
    pointer('pointerdown', slot(TODAY, 9), { minute: 560, pointerType: 'touch' });
    assert.ok(!column(TODAY).querySelector('.ag-pick:not([hidden])'));
    pointer('pointerup', slot(TODAY, 9), { minute: 560, pointerType: 'touch' });
    assert.doesNotMatch(location.hash, /nuovo/);
    click(slot(TODAY, 9), { detail: 1, minute: 560 });
    assert.equal(location.hash, newEvent(TODAY, '9:15', '10:15'));
    await flush(5);
  });

  it('il tasto destro e un evento esistente non cominciano una scelta', async () => {
    add(teamEvent());
    await visit(at('modo=settimana'));
    measure(TODAY);
    pointer('pointerdown', slot(TODAY, 9), { minute: 545, button: 2, buttons: 2 });
    pointer('pointerup', document.body, { minute: 545 });
    pointer('pointerdown', block(ID.team), { minute: 1090 });
    pointer('pointerup', document.body, { minute: 1100 });
    assert.doesNotMatch(location.hash, /nuovo/);
    assert.ok(!column(TODAY).querySelector('.ag-pick:not([hidden])'));
  });

  it('una scelta resta nel giorno dove è cominciata', async () => {
    await visit(at('modo=settimana'));
    measure(TODAY);
    measure('2026-12-11');
    pointer('pointerdown', slot(TODAY, 9), { minute: 545 });
    pointer('pointermove', slot('2026-12-11', 10), { minute: 620 });
    pointer('pointerup', slot('2026-12-11', 10), { minute: 620 });
    assert.equal(location.hash, newEvent(TODAY, '9:00', '10:30'));
    await flush(5);
  });

  for (const hash of ['modo=settimana', 'modo=giorno', 'modo=mese', 'modo=elenco']) {
    it(`un advisor in ${hash} non ha ore da toccare, né Nuovo evento, e premere sulla griglia non apre niente`, async () => {
      asRole('advisor');
      sample();
      await visit(at(hash));
      assert.equal(outlet.querySelector('.ag-slot'), null);
      assert.equal(byText(outlet, '.page-actions a', 'Nuovo evento'), null);
      const col = column(TODAY);
      if (col) {
        measure(TODAY);
        pointer('pointerdown', col, { minute: 545 });
        pointer('pointerup', col, { minute: 545 });
        click(col, { detail: 1, minute: 545 });
        assert.equal(col.querySelector('.ag-pick'), null);
      }
      assert.doesNotMatch(location.hash, /nuovo/);
    });
  }
});

describe('trascinamenti interrotti o involontari', () => {
  it('un Ctrl+clic del Mac (menu contestuale) non comincia una scelta e il clic dopo non apre niente', async () => {
    await visit(at('modo=settimana'));
    measure(TODAY);
    pointer('pointerdown', slot(TODAY, 9), { minute: 545, ctrlKey: true });
    assert.ok(!column(TODAY).querySelector('.ag-pick:not([hidden])'));
    slot(TODAY, 9).dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    pointer('pointermove', document.body, { minute: 800, buttons: 0 });
    pointer('pointerup', document.body, { minute: 800 });
    assert.doesNotMatch(location.hash, /nuovo/);
  });

  for (const [what, interrupt] of [
    ['il menu contestuale', () => slot(TODAY, 10).dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true }))],
    ['Esc', () => keydown(document.body, 'Escape')],
    ['la finestra che perde il fuoco', () => window.dispatchEvent(new window.Event('blur'))],
    ['un movimento senza tasto premuto', () => pointer('pointermove', document.body, { minute: 700, buttons: 0 })],
  ]) {
    it(`${what} interrompe un trascinamento: il rilascio dopo non apre niente`, async () => {
      await visit(at('modo=settimana'));
      measure(TODAY);
      pointer('pointerdown', slot(TODAY, 9), { minute: 545 });
      pointer('pointermove', document.body, { minute: 620 });
      assert.ok(column(TODAY).querySelector('.ag-pick:not([hidden])'));
      interrupt();
      assert.ok(!column(TODAY).querySelector('.ag-pick:not([hidden])'), 'la scelta sparisce');
      pointer('pointerup', document.body, { minute: 650 });
      assert.doesNotMatch(location.hash, /nuovo/);
    });
  }

  for (const [down, move, from, to] of [
    [554, 556, '9:00', '10:00'],
    [556, 553, '9:15', '10:15'],
  ]) {
    it(`un tremolio dal minuto ${down} al ${move}, oltre la riga del quarto d ora, resta un clic: dalle ${from} alle ${to}`, async () => {
      await visit(at('modo=settimana'));
      measure(TODAY);
      pointer('pointerdown', slot(TODAY, 9), { minute: down });
      pointer('pointermove', document.body, { minute: move });
      pointer('pointerup', document.body, { minute: move });
      click(slot(TODAY, 9), { detail: 1, minute: move });
      assert.equal(location.hash, newEvent(TODAY, from, to));
      await flush(5);
    });
  }

  it('un evento che arriva mentre si trascina non interrompe la scelta, e si vede appena la scelta finisce', async () => {
    await visit(at('modo=settimana'));
    const col = measure(TODAY);
    pointer('pointerdown', slot(TODAY, 9), { minute: 545 });
    pointer('pointermove', document.body, { minute: 620 });
    add(teamEvent());
    await flush(2);
    assert.equal(column(TODAY), col, 'la griglia non si ridisegna durante la scelta');
    assert.ok(col.querySelector('.ag-pick:not([hidden])'));
    keydown(document.body, 'Escape');
    await flush(3);
    assert.ok(block(ID.team), 'finita la scelta l evento arrivato si vede');
  });

  it('un evento che arriva mentre si trascina non impedisce di aprire il nuovo evento scelto', async () => {
    await visit(at('modo=settimana'));
    measure(TODAY);
    pointer('pointerdown', slot(TODAY, 9), { minute: 545 });
    pointer('pointermove', document.body, { minute: 650 });
    add(teamEvent());
    await flush(2);
    pointer('pointerup', document.body, { minute: 650 });
    click(slot(TODAY, 10), { detail: 1, minute: 650 });
    assert.equal(location.hash, newEvent(TODAY, '9:00', '11:00'));
    await flush(5);
  });
});

describe('penna e più puntatori', () => {
  it('un tocco della penna non apre niente da solo: lo apre il clic che segue, dal quarto d ora toccato', async () => {
    await visit(at('modo=settimana'));
    measure(TODAY);
    pointer('pointerdown', slot(TODAY, 9), { minute: 560, pointerType: 'pen' });
    pointer('pointerup', slot(TODAY, 9), { minute: 560, pointerType: 'pen' });
    assert.doesNotMatch(location.hash, /nuovo/, 'niente prima del clic');
    click(slot(TODAY, 9), { detail: 1, minute: 560 });
    assert.equal(location.hash, newEvent(TODAY, '9:15', '10:15'));
    await flush(5);
  });

  it('un trascinamento con la penna apre gli orari scelti', async () => {
    await visit(at('modo=settimana'));
    measure(TODAY);
    pointer('pointerdown', slot(TODAY, 9), { minute: 545, pointerType: 'pen' });
    pointer('pointermove', document.body, { minute: 650, pointerType: 'pen' });
    pointer('pointerup', document.body, { minute: 650, pointerType: 'pen' });
    assert.equal(location.hash, newEvent(TODAY, '9:00', '11:00'));
    await flush(5);
  });

  it('un dito sullo schermo mentre si trascina col mouse non cambia, non chiude e non annulla la scelta', async () => {
    await visit(at('modo=settimana'));
    measure(TODAY);
    pointer('pointerdown', slot(TODAY, 9), { minute: 545 });
    pointer('pointermove', document.body, { minute: 620 });
    const finger = { pointerType: 'touch', pointerId: 2 };
    pointer('pointermove', document.body, { minute: 900, ...finger });
    pointer('pointerup', document.body, { minute: 900, ...finger });
    pointer('pointercancel', document.body, { minute: 900, ...finger });
    assert.doesNotMatch(location.hash, /nuovo/, 'il dito non chiude la scelta');
    const pick = column(TODAY).querySelector('.ag-pick');
    assert.ok(pick && !pick.hidden, 'la scelta continua');
    assert.deepEqual(vars(pick, 'start', 'len'), ['540', '90']);
    pointer('pointerup', document.body, { minute: 620 });
    assert.equal(location.hash, newEvent(TODAY, '9:00', '10:30'));
    await flush(5);
  });
});

describe('fascia di tutto il giorno con molti eventi', () => {
  const holidays = (n) =>
    Array.from({ length: n }, (_, i) => event(extraId(i + 1), `Ferie ${i + 1}`, { date: '2026-12-08', end_date: '2026-12-10', participants: [ME] }));

  it('con tre eventi sovrapposti si vedono tutti, senza +N', async () => {
    add(...holidays(3));
    await visit(at('modo=settimana'));
    assert.equal(outlet.querySelectorAll('.ag-bar').length, 3);
    assert.equal(outlet.querySelector('.ag-band-more'), null);
    assert.equal(outlet.querySelector('.ag-band').style.getPropertyValue('--rows'), '3');
  });

  it('con cinque si vedono due righe e la terza dice +3 altri sui giorni coperti, con un link all elenco da quel giorno', async () => {
    add(...holidays(5));
    await visit(at('vista=miei&modo=settimana'));
    assert.equal(outlet.querySelectorAll('.ag-bar').length, 2);
    assert.equal(outlet.querySelector('.ag-band').style.getPropertyValue('--rows'), '3');
    const more = [...outlet.querySelectorAll('.ag-band-more')];
    assert.deepEqual(
      more.map((a) => [text(a), a.getAttribute('href'), a.style.getPropertyValue('--col')]),
      [
        ['+3 altri', '#/squadra/agenda?vista=miei&modo=elenco&data=2026-12-08', '3'],
        ['+3 altri', '#/squadra/agenda?vista=miei&modo=elenco&data=2026-12-09', '4'],
        ['+3 altri', '#/squadra/agenda?vista=miei&modo=elenco&data=2026-12-10', '5'],
      ],
    );
    assert.equal(more[0].getAttribute('aria-label'), '+3 altri eventi martedì 8 dic');
  });

  it('nel Giorno anche: due righe e +N verso l elenco da quel giorno', async () => {
    add(...holidays(4));
    await visit(at('modo=giorno&data=2026-12-09'));
    assert.equal(outlet.querySelectorAll('.ag-bar').length, 2);
    const more = outlet.querySelector('.ag-band-more');
    assert.equal(text(more), '+2 altri');
    assert.equal(more.getAttribute('href'), '#/squadra/agenda?modo=elenco&data=2026-12-09');
  });
});

describe('finestra di un evento', () => {
  it('un clic sul blocco apre titolo, quando, partecipanti, luogo, Apri e Modifica', async () => {
    sample();
    await visit(at('modo=settimana'));
    block(ID.single).click();
    const win = dialog();
    assert.ok(win);
    assert.equal(text(win.querySelector('h2')), 'Esame di Analisi');
    assert.deepEqual(fields(win), [['Quando', 'Venerdì 11 dic 2026, 09:00-12:00'], ['Partecipanti', 'Bruno'], ['Luogo', 'Aula 3']]);
    assert.equal(win.querySelector('.ag-dialog-fields a'), null, 'un luogo che non è un indirizzo web resta testo');
    const open = byText(win, 'a', 'Apri');
    const edit = byText(win, 'a', 'Modifica');
    assert.equal(open.getAttribute('href'), `#/elemento/${ID.single}`);
    assert.equal(edit.getAttribute('href'), `#/modifica/${ID.single}`);
  });

  it('un evento della squadra elenca tutti i partecipanti e il luogo web è un link che si apre a parte', async () => {
    sample();
    await visit(at('modo=settimana'));
    block(ID.team).click();
    const win = dialog();
    assert.deepEqual(fields(win), [['Quando', 'Giovedì 10 dic 2026, 18:00-19:00'], ['Partecipanti', 'Anna, Bruno'], ['Luogo', 'https://meet.example.com/alfa']]);
    assert.equal(win.querySelectorAll('.ag-dialog-fields .member-chip').length, 2);
    const link = win.querySelector('.ag-dialog-fields a');
    assert.equal(link.getAttribute('href'), 'https://meet.example.com/alfa');
    assert.equal(link.getAttribute('target'), '_blank');
    assert.equal(link.getAttribute('rel'), 'noopener noreferrer nofollow');
  });

  for (const place of ['javascript:alert(1)', 'www.example.com', 'data:text/html,<b>x</b>']) {
    it(`il luogo «${place}» resta testo`, async () => {
      add(event(extraId(1), 'Prova', { date: TODAY, start: 540, end: 600, participants: [ME], place }));
      await visit(at('modo=settimana'));
      block(extraId(1)).click();
      assert.equal(dialog().querySelector('.ag-dialog-fields a'), null);
      assert.ok(text(dialog()).includes(place));
    });
  }

  it('senza luogo non c è la riga del luogo', async () => {
    sample();
    await visit(at('modo=settimana'));
    bar(ID.days).click();
    assert.deepEqual(fields(dialog()), [['Quando', 'Da sabato 12 dic 2026 a lunedì 14 dic 2026'], ['Partecipanti', 'Anna, Chiara']]);
  });

  it('un advisor vede Apri ma non Modifica', async () => {
    asRole('advisor');
    sample();
    await visit(at('modo=settimana'));
    block(ID.team).click();
    assert.ok(byText(dialog(), 'a', 'Apri'));
    assert.equal(byText(dialog(), 'a', 'Modifica'), null);
  });

  it('gli eventi sono pulsanti: dalla fascia e dal mese si apre la stessa finestra', async () => {
    sample();
    await visit(at('modo=settimana'));
    assert.equal(block(ID.team).tagName, 'BUTTON');
    assert.equal(bar(ID.days).tagName, 'BUTTON');
    bar(ID.days).click();
    assert.equal(text(dialog().querySelector('h2')), 'Fiera di settore');
    dialog().querySelector('[aria-label="Chiudi"]').click();
    await visit(at('modo=mese'));
    const chip = outlet.querySelector(`td[data-date="2026-12-11"] .ag-chip[data-event="${ID.single}"]`);
    assert.equal(chip.tagName, 'BUTTON');
    chip.click();
    assert.equal(text(dialog().querySelector('h2')), 'Esame di Analisi');
    assert.equal(document.querySelectorAll('dialog').length, 1);
  });

  it('Esc chiude la finestra e il focus torna sull evento', async () => {
    sample();
    await visit(at('modo=settimana'));
    block(ID.single).focus();
    block(ID.single).click();
    const ev = keydown(dialog(), 'Escape');
    assert.ok(ev.defaultPrevented);
    assert.equal(dialog(), null);
    assert.equal(document.activeElement, block(ID.single));
  });

  it('anche l annullamento del browser (Esc della finestra nativa) e la × la chiudono, col focus sull evento', async () => {
    sample();
    await visit(at('modo=mese'));
    const chip = () => outlet.querySelector(`td[data-date="2026-12-13"] .ag-chip[data-event="${ID.days}"]`);
    chip().click();
    dialog().dispatchEvent(new window.Event('cancel', { cancelable: true }));
    assert.equal(dialog(), null);
    assert.equal(document.activeElement, chip());
    chip().click();
    dialog().querySelector('[aria-label="Chiudi"]').click();
    assert.equal(dialog(), null);
    assert.equal(document.activeElement, chip());
  });

  it('se la pagina si aggiorna mentre è aperta, chiudendola il focus va sull evento ridisegnato', async () => {
    sample();
    await visit(at('modo=settimana'));
    block(ID.single).click();
    const before = block(ID.single);
    store.applyItem(event(extraId(1), 'Nuovo arrivo', { date: TODAY, start: 600, end: 660, participants: [ME] }));
    await flush(1);
    assert.notEqual(block(ID.single), before);
    keydown(dialog(), 'Escape');
    assert.equal(document.activeElement, block(ID.single));
  });

  it('se l evento sparisce mentre è aperta, chiudendola il focus va sul periodo mostrato', async () => {
    sample();
    await visit(at('modo=settimana'));
    block(ID.single).focus();
    block(ID.single).click();
    store.applyItem(singleEvent({ version: 2, deleted_at: '2026-12-10T09:30:00Z' }));
    await flush(1);
    keydown(dialog(), 'Escape');
    assert.equal(dialog(), null);
    assert.equal(block(ID.single), null);
    // Senza l evento il focus torna sul periodo mostrato, non sul fondo della pagina.
    assert.equal(document.activeElement, outlet.querySelector('.ag-period'));
  });

  it('Apri porta alla pagina dell evento e chiude la finestra', async () => {
    sample();
    await visit(at('modo=settimana'));
    block(ID.single).click();
    byText(dialog(), 'a', 'Apri').click();
    await flush(10);
    assert.equal(location.hash, `#/elemento/${ID.single}`);
    assert.equal(dialog(), null);
    assert.equal(outlet.querySelector('.ag-view'), null);
  });

  it('uscendo dalla pagina la finestra si chiude', async () => {
    sample();
    await visit(at('modo=settimana'));
    block(ID.team).click();
    await visit('#/squadra/canvas');
    assert.equal(dialog(), null);
  });
});

describe('colori degli eventi', () => {
  it('un evento della squadra ha il colore del tema, non quello di una persona', async () => {
    sample();
    await visit(at('modo=settimana'));
    const el = block(ID.team);
    assert.ok(el.classList.contains('ag-ev-team'));
    assert.ok(!el.classList.contains('ag-ev-single'));
    assert.deepEqual(vars(el, 'ev-bg', 'ev-fg'), ['', '']);
    assert.ok(bar(ID.days).classList.contains('ag-ev-team'));
  });

  // [colore del profilo, sfondo, testo]
  for (const [color, bg, fg] of [
    ['#18794e', '#18794e', '#ffffff'],
    ['#f5d90a', '#f5d90a', '#000000'],
    ['#F5D90A', '#f5d90a', '#000000'],
    ['#fff', '#ffffff', '#000000'],
    ['#000000', '#000000', '#ffffff'],
    [null, '#8a8f98', '#000000'],
    ['rosso', '#8a8f98', '#000000'],
    ['#12345', '#8a8f98', '#000000'],
    ['red;background:url(x)', '#8a8f98', '#000000'],
  ]) {
    it(`l evento di una persona con il colore ${color} ha sfondo ${bg} e testo ${fg}`, async () => {
      colorOf(OTHER, color);
      sample();
      await visit(at('modo=settimana'));
      const el = block(ID.single);
      assert.ok(el.classList.contains('ag-ev-single'));
      assert.deepEqual(vars(el, 'ev-bg', 'ev-fg'), [bg, fg]);
    });
  }

  it('l evento di chi non è più nel progetto ha il colore di riserva', async () => {
    add(event(extraId(1), 'Prova', { date: TODAY, start: 540, end: 600, participants: ['00000000-0000-4000-8000-0000000000ff'] }));
    await visit(at('modo=settimana'));
    assert.deepEqual(vars(block(extraId(1)), 'ev-bg', 'ev-fg'), ['#8a8f98', '#000000']);
  });

  it('nel mese le persone hanno gli stessi colori', async () => {
    sample();
    await visit(at('modo=mese'));
    const chip = outlet.querySelector(`.ag-chip[data-event="${ID.single}"]`);
    assert.deepEqual(vars(chip, 'ev-bg', 'ev-fg'), ['#18794e', '#ffffff']);
    assert.ok(outlet.querySelector(`.ag-chip[data-event="${ID.team}"]`).classList.contains('ag-ev-team'));
  });

  // Not by colour alone: the default profile colour is close to the theme's, and some people do not see colours.
  for (const hash of ['modo=settimana', 'modo=giorno&data=2026-12-12', 'modo=mese']) {
    it(`in ${hash} un evento della squadra ha l icona delle persone, quello di una persona no`, async () => {
      sample();
      add(event(extraId(1), 'Consegna', { date: '2026-12-12', participants: [OTHER] }));
      await visit(at(hash));
      const team = [...outlet.querySelectorAll('.ag-ev-team')];
      const single = [...outlet.querySelectorAll('.ag-ev-single')];
      assert.ok(team.length > 0 && single.length > 0);
      for (const el of team) {
        const marks = el.querySelectorAll('svg.ag-ev-mark');
        assert.equal(marks.length, 1, `${el.dataset.event} ha l icona`);
        assert.equal(marks[0].getAttribute('aria-hidden'), 'true');
      }
      assert.ok(single.every((el) => !el.querySelector('svg')), 'nessuna icona sugli eventi di una persona');
    });
  }

  it('l icona sta con l orario o col titolo, così un evento breve resta su una riga', async () => {
    add(teamEvent(), event(extraId(1), 'Saluti', { date: TODAY, start: 600, end: 615, participants: [ME, OTHER] }));
    await visit(at('modo=settimana'));
    assert.equal(block(ID.team).querySelector('.ag-ev-mark').parentElement, block(ID.team).querySelector('.ag-ev-time'));
    assert.equal(block(extraId(1)).querySelector('.ag-ev-mark').parentElement, block(extraId(1)).querySelector('.ag-ev-time'));
  });

  it('nella legenda il colore del team ha la stessa icona degli eventi del team', async () => {
    await visit(at('modo=settimana'));
    const legend = outlet.querySelector('.ag-legend');
    assert.ok(legend.querySelector('.ag-swatch.ag-ev-team svg.ag-ev-mark'));
    assert.equal(legend.querySelector('.ag-swatch.ag-ev-single svg'), null);
  });

  it('il nome di chi partecipa e l orario sono nel nome del pulsante, non solo nel colore', async () => {
    sample();
    await visit(at('modo=settimana'));
    assert.equal(block(ID.single).getAttribute('aria-label'), 'Esame di Analisi, 09:00-12:00, Bruno');
    assert.equal(block(ID.team).getAttribute('aria-label'), 'Riunione con il mentor, 18:00-19:00, evento del team');
    assert.equal(bar(ID.days).getAttribute('aria-label'), 'Fiera di settore, Dal 12 dic al 14 dic, evento del team');
  });

  for (const hash of ['modo=settimana', 'modo=giorno', 'modo=mese']) {
    it(`in ${hash} c è la legenda dei colori, con il mio colore per gli eventi di una persona`, async () => {
      await visit(at(hash));
      const legend = outlet.querySelector('.ag-legend');
      assert.equal(legend.getAttribute('aria-label'), 'Legenda');
      assert.deepEqual([...legend.querySelectorAll('li')].map(text), ['Evento del team', 'Evento di una persona: il colore del suo profilo']);
      assert.ok(legend.querySelector('.ag-swatch.ag-ev-team'));
      assert.equal(legend.querySelector('.ag-swatch.ag-ev-single').style.getPropertyValue('--ev-bg'), '#4f5bd5');
    });
  }

  it('nell Elenco la legenda non c è', async () => {
    await visit(at('modo=elenco'));
    assert.equal(outlet.querySelector('.ag-legend'), null);
  });
});

describe('Solo i miei ed eventi nel cestino in ogni vista', () => {
  // [indirizzo, eventi di tutti, eventi miei]
  for (const [hash, all, mine] of [
    ['modo=settimana', [ID.days, ID.team, ID.single], [ID.days, ID.team]],
    ['modo=giorno&data=2026-12-11', [ID.single], []],
    ['modo=giorno', [ID.team], [ID.team]],
    ['modo=mese', [ID.team, ID.single, ID.days], [ID.team, ID.days]],
  ]) {
    it(`in ${hash} Solo i miei mostra solo gli eventi dove sono tra i partecipanti`, async () => {
      sample();
      await visit(at(hash));
      assert.deepEqual(shownEvents().sort(), [...all].sort());
      await visit(at(`vista=miei&${hash}`));
      assert.deepEqual(shownEvents().sort(), [...mine].sort());
      assert.equal(text(outlet.querySelector('nav.ag-filter .is-active')), 'Solo i miei');
    });
  }

  it('in Elenco Solo i miei mostra solo gli eventi dove sono tra i partecipanti', async () => {
    sample();
    await visit(at('vista=miei&modo=elenco'));
    assert.deepEqual(listedEvents(), [ID.team, ID.days]);
  });

  for (const hash of ['modo=settimana', 'modo=giorno&data=2026-12-11', 'modo=mese', 'modo=elenco']) {
    it(`in ${hash} gli eventi nel cestino non compaiono`, async () => {
      add(teamEvent({ deleted_at: '2026-12-09T10:00:00Z' }), singleEvent({ deleted_at: '2026-12-09T10:00:00Z' }), daysEvent({ deleted_at: '2026-12-09T10:00:00Z' }));
      await visit(at(hash));
      assert.deepEqual(shownEvents(), []);
      assert.deepEqual(listedEvents(), []);
    });
  }
});

describe('Elenco dal giorno mostrato', () => {
  it('l Elenco parte dal giorno dell indirizzo, senza Oggi e Domani', async () => {
    sample();
    add(event(extraId(1), 'Consegna', { date: '2027-01-15', participants: [ME] }));
    await visit(at('modo=elenco&data=2026-12-13'));
    assert.deepEqual([...outlet.querySelectorAll('.ag-day h2')].map(text), ['Domenica 13 dic', 'Lunedì 14 dic']);
    await visit(at('modo=elenco&data=2027-01-10'));
    assert.deepEqual([...outlet.querySelectorAll('.ag-day h2')].map(text), ['Venerdì 15 gen']);
  });

  it('un periodo senza eventi lo dice', async () => {
    await visit(at('modo=elenco&data=2027-03-01'));
    assert.equal(text(outlet.querySelector('.empty')), 'Nessun evento in questi giorni.');
    await visit(at('vista=miei&modo=elenco&data=2027-03-01'));
    assert.equal(text(outlet.querySelector('.empty')), 'Non partecipi a nessun evento in questi giorni.');
  });
});

describe('aggiornamento dal vivo del calendario', () => {
  it('un evento che arriva compare nella griglia e lo scorrimento resta dove era', async () => {
    await visit(at('modo=settimana'));
    const scroller = outlet.querySelector('.ag-scroll');
    scroller.scrollTop = 300;
    scroller.scrollLeft = 40;
    store.applyItem(teamEvent());
    await flush(1);
    assert.ok(block(ID.team));
    assert.equal(outlet.querySelector('.ag-scroll').scrollTop, 300);
    assert.equal(outlet.querySelector('.ag-scroll').scrollLeft, 40);
  });

  it('un nome o un colore cambiato tra i membri si aggiorna, sempre senza scorrere', async () => {
    sample();
    await visit(at('modo=giorno&data=2026-12-11'));
    outlet.querySelector('.ag-scroll').scrollTop = 720;
    store.setMembers(members().map((m) => (m.user_id === OTHER ? { ...m, display_name: 'Bruno Neri', color: '#f5d90a' } : m)));
    store.emit('members', store.state.members);
    await flush(1);
    assert.equal(block(ID.single).getAttribute('aria-label'), 'Esame di Analisi, 09:00-12:00, Bruno Neri');
    assert.deepEqual(vars(block(ID.single), 'ev-bg', 'ev-fg'), ['#f5d90a', '#000000']);
    assert.equal(outlet.querySelector('.ag-scroll').scrollTop, 720);
  });

  it('un evento spostato a un altra ora si sposta nella griglia', async () => {
    sample();
    await visit(at('modo=settimana'));
    store.applyItem(singleEvent({ version: 2, data: { date: '2026-12-08', start: 840, end: 900, participants: [OTHER] } }));
    await flush(1);
    assert.ok(block(ID.single, column('2026-12-08')));
    assert.deepEqual(vars(block(ID.single), 'start', 'len'), ['840', '60']);
  });

  it('se un aggiornamento toglie l evento che aveva il focus, il focus va sul periodo mostrato', async () => {
    sample();
    await visit(at('modo=settimana'));
    block(ID.single).focus();
    store.applyItem(singleEvent({ version: 2, deleted_at: '2026-12-10T09:30:00Z' }));
    await flush(1);
    assert.equal(block(ID.single), null);
    assert.equal(document.activeElement, outlet.querySelector('.ag-period'));
  });

  it('se un aggiornamento toglie il +N che aveva il focus, il focus va sul periodo mostrato', async () => {
    const holidays = Array.from({ length: 4 }, (_, i) => event(extraId(i + 1), `Ferie ${i + 1}`, { date: '2026-12-08', end_date: '2026-12-10', participants: [ME] }));
    add(...holidays);
    await visit(at('modo=settimana'));
    outlet.querySelector('.ag-band-more').focus();
    store.applyItem({ ...holidays[3], version: 2, deleted_at: '2026-12-10T09:30:00Z' });
    await flush(1);
    assert.equal(outlet.querySelector('.ag-band-more'), null);
    assert.equal(document.activeElement, outlet.querySelector('.ag-period'));
  });

  it('dopo un aggiornamento il focus resta sull evento che lo aveva', async () => {
    sample();
    await visit(at('modo=settimana'));
    block(ID.single).focus();
    store.applyItem(event(extraId(1), 'Nuovo arrivo', { date: TODAY, participants: [ME] }));
    await flush(1);
    assert.equal(document.activeElement, block(ID.single));
  });

  it('le modifiche ad altri tipi di elementi non ridisegnano il calendario', async () => {
    await visit(at('modo=settimana'));
    const before = outlet.querySelector('.ag-view');
    store.applyItem(item({ id: '11111111-1111-4111-8111-111111111111', kind: 'idea', title: 'Idea alfa', status: 'nuova', data: {} }));
    await flush(1);
    assert.equal(outlet.querySelector('.ag-view'), before);
  });
});
