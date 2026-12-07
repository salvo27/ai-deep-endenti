import { describe, it, before, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom, flush, text, byText } from '../setup/dom.mjs';
import { ADVISOR, IDS, ME, OTHER, PROJECT, XSS, item, members, shiftDay } from '../setup/fixtures.mjs';

// The Agenda tab of the Squadra page in its Elenco view: the events of the next 28 days, grouped by day. Time stands
// still on Thursday 10 December 2026 at 10:00 in Italy (09:00 UTC), whatever the zone of the computer, so the days have
// their names here and not worked out by the site. The other views are in agenda-calendar.test.mjs.
let api;
let store;
let router;
let app;
let original;
let outlet;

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
  extra: 'e0000000-0000-4000-8000-000000000004',
  more: 'e0000000-0000-4000-8000-000000000005',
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

function event(id, title, data, over = {}) {
  return item({ id, kind: 'event', title, data, ...over });
}
const add = (...rows) => rows.forEach((row) => store.applyItem(row));

// A team event this evening, a single person's exam tomorrow, a fair from Saturday to Monday.
const teamEvent = (over) =>
  event(ID.team, 'Riunione con il mentor', { date: TODAY, start: 1080, end: 1140, participants: [ME, OTHER], place: 'https://meet.example.com/alfa' }, over);
const singleEvent = (over) =>
  event(ID.single, 'Esame di Analisi', { date: '2026-12-11', start: 540, end: 720, participants: [OTHER], place: 'Aula 3' }, { created_by: OTHER, updated_by: OTHER, ...over });
const daysEvent = (over) => event(ID.days, 'Fiera di settore', { date: '2026-12-12', end_date: '2026-12-14', participants: [ME, ADVISOR] }, over);
const sample = () => add(teamEvent(), singleEvent(), daysEvent());

const days = () => [...outlet.querySelectorAll('.ag-day')];
const dayTitles = () => days().map((day) => text(day.querySelector('h2')));
const titlesOn = (title) => [...days().find((day) => text(day.querySelector('h2')) === title).querySelectorAll('.ag-event .item-link')].map(text);
const allTitles = () => [...outlet.querySelectorAll('.ag-event .item-link')].map(text);
const eventsOf = (id) => [...outlet.querySelectorAll('.ag-event')].filter((el) => el.querySelector(`a[href="#/elemento/${id}"]`));
const eventOf = (id) => eventsOf(id)[0] || null;
const newButton = () => byText(outlet, '.page-actions a', 'Nuovo evento');
// What a person reads, without the initials of the avatars.
function plain(el) {
  const copy = el.cloneNode(true);
  copy.querySelectorAll('.avatar').forEach((avatar) => avatar.remove());
  return text(copy);
}
const asRole = (role) => store.setMembers(members().map((m) => (m.user_id === ME ? { ...m, role } : m)));

describe('scheda Agenda della pagina Squadra', () => {
  it('sta prima di Disponibilità e si apre su #/squadra/agenda', async () => {
    await visit(TAB);
    const tabs = [...outlet.querySelectorAll('.tabs:not(.subtabs) .tab')];
    assert.deepEqual(tabs.map(text), ['Team Canvas', 'Divisione delle quote', 'Agenda', 'Disponibilità', 'Ore lavorate']);
    assert.deepEqual(tabs.map((a) => a.getAttribute('href')), ['#/squadra/canvas', '#/squadra/quote', '#/squadra/agenda', '#/squadra/disponibilita', '#/squadra/ore']);
    const active = outlet.querySelector('.tabs:not(.subtabs) .tab.is-active');
    assert.equal(text(active), 'Agenda');
    assert.equal(active.getAttribute('aria-current'), 'page');
    assert.equal(text(outlet.querySelector('h1')), 'Squadra');
  });

  for (const hash of [TAB, AGENDA, '#/squadra/agenda?modo=mese']) {
    it(`in ${hash} spiega che gli eventi li vedono tutti e manda le cose private nei propri impegni`, async () => {
      const body = await visit(hash);
      assert.match(body, /Gli eventi del progetto\. Li vedono tutti, advisor compresi, e restano nello storico anche se annullati\./);
      const link = byText(outlet, '.tab-body a', 'Per le cose private');
      assert.equal(text(link), 'Per le cose private segna solo l\'ora nei tuoi impegni');
      assert.equal(link.getAttribute('href'), '#/squadra/disponibilita?vista=miei');
    });
  }
});

describe('eventi dei prossimi 28 giorni, per giorno', () => {
  it('l Elenco parte da oggi e mostra i 28 giorni come periodo', async () => {
    const body = await visit(AGENDA);
    assert.equal(outlet.querySelector('.ag-view').dataset.view, 'elenco');
    assert.equal(text(outlet.querySelector('.ag-period')), '10 dic 2026 - 6 gen 2027');
    assert.match(body, /Nessun evento nei prossimi 28 giorni\./);
  });

  it('raggruppa per giorno con Oggi, Domani e poi giorno della settimana e data, solo i giorni con eventi', async () => {
    sample();
    await visit(AGENDA);
    assert.deepEqual(dayTitles(), ['Oggi', 'Domani', 'Sabato 12 dic', 'Domenica 13 dic', 'Lunedì 14 dic']);
    assert.deepEqual(days().map((day) => day.querySelector('time').getAttribute('datetime')), [TODAY, '2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14']);
    assert.deepEqual(titlesOn('Oggi'), ['Riunione con il mentor']);
    assert.deepEqual(titlesOn('Domani'), ['Esame di Analisi']);
  });

  it('il giorno senza eventi tra due giorni con eventi non compare', async () => {
    add(teamEvent(), event(ID.extra, 'Consegna del bando', { date: '2026-12-15', participants: [ME] }));
    await visit(AGENDA);
    assert.deepEqual(dayTitles(), ['Oggi', 'Martedì 15 dic']);
  });

  for (const [offset, when, shown] of [
    [-1, 'di ieri', false],
    [0, 'di oggi', true],
    [1, 'di domani', true],
    [27, 'tra 27 giorni', true],
    [28, 'tra 28 giorni', false],
  ]) {
    it(`un evento ${when} ${shown ? 'compare' : 'non compare'}`, async () => {
      add(event(ID.extra, 'Scadenza', { date: shiftDay(TODAY, offset), participants: [ME] }));
      await visit(AGENDA);
      assert.deepEqual(allTitles(), shown ? ['Scadenza'] : []);
    });
  }

  it('il 27° giorno da oggi è l ultimo e porta il suo nome', async () => {
    add(event(ID.extra, 'Scadenza', { date: '2027-01-06', participants: [ME] }));
    await visit(AGENDA);
    assert.deepEqual(dayTitles(), ['Mercoledì 6 gen']);
  });

  it('un evento di più giorni iniziato ieri compare oggi e domani con il primo e l ultimo giorno', async () => {
    add(event(ID.days, 'Fiera di settore', { date: '2026-12-09', end_date: '2026-12-11', participants: [ME, OTHER] }));
    await visit(AGENDA);
    assert.deepEqual(dayTitles(), ['Oggi', 'Domani']);
    assert.deepEqual(eventsOf(ID.days).map((el) => text(el.querySelector('.ag-when'))), ['Dal 9 dic all\'11 dic', 'Dal 9 dic all\'11 dic']);
  });

  it('in un giorno vengono prima gli eventi di tutto il giorno, poi per ora di inizio, poi per titolo', async () => {
    add(
      event(extraId(1), 'Zeta', { date: TODAY, start: 540, end: 600, participants: [ME] }),
      event(extraId(2), 'Cena', { date: TODAY, start: 1200, end: 1260, participants: [ME] }),
      event(extraId(3), 'Alfa', { date: TODAY, start: 540, end: 570, participants: [ME] }),
      event(extraId(4), 'Consegna del bando', { date: TODAY, participants: [ME] }),
      event(extraId(5), 'Colazione', { date: TODAY, start: 480, end: 540, participants: [ME] }),
    );
    await visit(AGENDA);
    assert.deepEqual(titlesOn('Oggi'), ['Consegna del bando', 'Colazione', 'Alfa', 'Zeta', 'Cena']);
    assert.deepEqual([...outlet.querySelectorAll('.ag-when')].map(text), ['Tutto il giorno', '08:00-09:00', '09:00-09:30', '09:00-10:00', '20:00-21:00']);
  });

  for (const [start, end, when] of [
    [0, 15, '00:00-00:15'],
    [1080, 1140, '18:00-19:00'],
    [1425, 1440, '23:45-24:00'],
  ]) {
    it(`un evento dalle ${start} alle ${end} (minuti) mostra ${when}`, async () => {
      add(event(ID.extra, 'Prova', { date: TODAY, start, end, participants: [ME] }));
      await visit(AGENDA);
      assert.equal(text(outlet.querySelector('.ag-when')), when);
    });
  }

  it('gli eventi nel cestino non compaiono', async () => {
    add(teamEvent(), singleEvent({ deleted_at: '2026-12-09T10:00:00Z' }));
    await visit(AGENDA);
    assert.deepEqual(allTitles(), ['Riunione con il mentor']);
    assert.deepEqual(dayTitles(), ['Oggi']);
  });

  it('ogni titolo porta alla pagina dell evento', async () => {
    sample();
    await visit(AGENDA);
    assert.equal(eventOf(ID.single).querySelector('.item-link').getAttribute('href'), `#/elemento/${ID.single}`);
    assert.equal(eventOf(ID.team).querySelector('.item-link').getAttribute('href'), `#/elemento/${ID.team}`);
  });

  it('gli altri elementi del progetto non compaiono', async () => {
    add(item({ id: IDS.idea, kind: 'idea', title: 'Idea alfa', status: 'nuova', data: { owner: ME } }), teamEvent());
    await visit(AGENDA);
    assert.deepEqual(allTitles(), ['Riunione con il mentor']);
  });
});

describe('eventi della squadra ed eventi di una persona', () => {
  it('un evento con più persone è una scheda con avatar e nomi dei partecipanti', async () => {
    sample();
    await visit(AGENDA);
    const card = eventOf(ID.team);
    assert.ok(card.classList.contains('card'));
    assert.ok(card.classList.contains('ag-team'));
    assert.equal(text(card.querySelector('.ag-when')), '18:00-19:00');
    const people = card.querySelector('.ag-people');
    assert.equal(people.getAttribute('aria-label'), 'Partecipanti');
    assert.deepEqual([...people.querySelectorAll('li')].map(plain), ['Anna', 'Bruno']);
    assert.equal(people.querySelectorAll('.avatar').length, 2);
  });

  it('un evento di una persona sola è una riga leggera «Bruno · Esame di Analisi»', async () => {
    sample();
    await visit(AGENDA);
    const row = eventOf(ID.single);
    assert.ok(!row.classList.contains('card'));
    assert.ok(row.classList.contains('ag-single'));
    assert.equal(plain(row.querySelector('.ag-what')), 'Bruno · Esame di Analisi');
    assert.equal(row.querySelectorAll('.avatar').length, 1);
    assert.equal(text(row.querySelector('.ag-when')), '09:00-12:00');
    assert.equal(row.querySelector('.ag-people'), null);
  });

  for (const [count, team] of [
    [1, false],
    [2, true],
    [3, true],
  ]) {
    it(`con ${count} ${count === 1 ? 'partecipante' : 'partecipanti'} è ${team ? 'una scheda della squadra' : 'una riga di una persona'}`, async () => {
      add(event(ID.extra, 'Prova', { date: TODAY, participants: [ME, OTHER, ADVISOR].slice(0, count) }));
      await visit(AGENDA);
      const el = eventOf(ID.extra);
      assert.equal(el.classList.contains('ag-team'), team);
      assert.equal(el.classList.contains('ag-single'), !team);
      if (team) assert.equal(el.querySelectorAll('.ag-people li').length, count);
    });
  }

  it('chi non è più nel progetto compare come «Ex membro»', async () => {
    add(event(ID.extra, 'Prova', { date: TODAY, participants: [ME, GONE] }), event(ID.more, 'Altra prova', { date: TODAY, participants: [GONE] }));
    await visit(AGENDA);
    assert.match(text(eventOf(ID.extra).querySelector('.ag-people')), /Ex membro/);
    assert.equal(plain(eventOf(ID.more).querySelector('.ag-what')), 'Ex membro · Altra prova');
  });

  it('un evento di tutto il giorno dice «Tutto il giorno», uno di più giorni il primo e l ultimo giorno', async () => {
    add(event(ID.extra, 'Consegna', { date: TODAY, participants: [ME] }), daysEvent());
    await visit(AGENDA);
    assert.equal(text(eventOf(ID.extra).querySelector('.ag-when')), 'Tutto il giorno');
    assert.deepEqual(eventsOf(ID.days).map((el) => text(el.querySelector('.ag-when'))), ['Dal 12 dic al 14 dic', 'Dal 12 dic al 14 dic', 'Dal 12 dic al 14 dic']);
  });
});

describe('luogo dell evento', () => {
  // [luogo, indirizzo del link o null se resta testo, testo dopo il link]
  for (const [place, href, rest] of [
    ['https://meet.example.com/alfa', 'https://meet.example.com/alfa', ''],
    ['http://example.com/aula', 'http://example.com/aula', ''],
    ['HTTPS://EXAMPLE.COM/A', 'HTTPS://EXAMPLE.COM/A', ''],
    ['https://zoom.example.com/j/123 codice 456', 'https://zoom.example.com/j/123', ' codice 456'],
    ['https://example.com/aula, secondo piano', 'https://example.com/aula', ', secondo piano'],
    ['https://', null],
    ['javascript:alert(1)', null],
    ['JavaScript:alert(document.cookie)', null],
    ['data:text/html,<script>alert(1)</script>', null],
    ['mailto:anna@example.com', null],
    ['ftp://example.com/file', null],
    ['www.example.com', null],
    ['Aula 3, via Roma 1', null],
    ['Vedi https://example.com', null],
    [XSS, null],
  ]) {
    it(`«${place}» ${href ? 'diventa un link che si apre in un\'altra scheda' : 'resta testo'}`, async () => {
      add(event(ID.extra, 'Prova', { date: TODAY, participants: [ME, OTHER], place }));
      await visit(AGENDA);
      const el = eventOf(ID.extra).querySelector('.ag-place');
      assert.equal(text(el), `Luogo: ${place}`.replace(/\s+/g, ' ').trim());
      const link = el.querySelector('a');
      assert.equal(document.querySelector('img[src="x"]'), null);
      assert.equal(window.__xss, undefined);
      if (!href) return assert.equal(link, null);
      assert.equal(link.getAttribute('href'), href);
      assert.equal(text(link), href);
      assert.equal(link.getAttribute('target'), '_blank');
      assert.equal(link.getAttribute('rel'), 'noopener noreferrer nofollow');
      return assert.equal(link.nextSibling?.nodeValue ?? '', rest);
    });
  }

  it('nella riga di una persona il luogo è testo dopo il titolo', async () => {
    sample();
    await visit(AGENDA);
    assert.equal(text(eventOf(ID.single).querySelector('.ag-place')), 'Luogo: Aula 3');
  });

  it('senza luogo non c è la riga del luogo', async () => {
    sample();
    await visit(AGENDA);
    assert.equal(eventOf(ID.days).querySelector('.ag-place'), null);
  });
});

describe('filtro Tutti / Solo i miei', () => {
  it('«Solo i miei» mostra solo gli eventi in cui sono tra i partecipanti', async () => {
    sample();
    await visit(MINE);
    assert.deepEqual(allTitles(), ['Riunione con il mentor', 'Fiera di settore', 'Fiera di settore', 'Fiera di settore']);
    assert.deepEqual(dayTitles(), ['Oggi', 'Sabato 12 dic', 'Domenica 13 dic', 'Lunedì 14 dic']);
  });

  it('per Bruno «Solo i miei» mostra la riunione e il suo esame, non la fiera', async () => {
    sample();
    store.state.user = { id: OTHER };
    store.setMembers(members());
    await visit(MINE);
    assert.deepEqual(allTitles(), ['Riunione con il mentor', 'Esame di Analisi']);
  });

  it('le due viste sono link che sostituiscono la voce della cronologia, con quella aperta segnata', async () => {
    await visit(MINE);
    const nav = outlet.querySelector('nav.ag-filter');
    assert.equal(nav.getAttribute('aria-label'), 'Vista');
    const tabs = [...nav.querySelectorAll('.tab')];
    assert.deepEqual(tabs.map(text), ['Tutti', 'Solo i miei']);
    assert.deepEqual(tabs.map((a) => a.getAttribute('href')), [AGENDA, MINE]);
    assert.ok(tabs.every((a) => a.hasAttribute('data-replace')));
    assert.equal(text(nav.querySelector('.is-active')), 'Solo i miei');
    await visit(AGENDA);
    assert.equal(text(outlet.querySelector('nav.ag-filter .is-active')), 'Tutti');
  });

  it('una vista sconosciuta mostra tutti gli eventi', async () => {
    sample();
    await visit('#/squadra/agenda?vista=altro&modo=elenco');
    assert.equal(text(outlet.querySelector('nav.ag-filter .is-active')), 'Tutti');
    assert.ok(allTitles().includes('Esame di Analisi'));
  });
});

describe('pulsante Nuovo evento', () => {
  for (const [role, shown] of [
    ['admin', true],
    ['member', true],
    ['advisor', false],
  ]) {
    it(`${shown ? 'c è' : 'non c è'} per chi è ${role}`, async () => {
      asRole(role);
      sample();
      await visit(AGENDA);
      const button = newButton();
      assert.equal(Boolean(button), shown);
      if (shown) assert.equal(button.getAttribute('href'), '#/nuovo/event');
      assert.equal(days().length, 5, 'l agenda si legge in ogni ruolo');
    });
  }

  it('c è anche nella vista «Solo i miei», nella pagina vuota e in ogni vista del calendario', async () => {
    await visit(MINE);
    assert.ok(newButton());
    for (const modo of ['settimana', 'mese', 'giorno']) {
      await visit(`${TAB}?modo=${modo}`);
      assert.equal(newButton().getAttribute('href'), '#/nuovo/event', modo);
    }
  });
});

describe('agenda vuota', () => {
  it('senza eventi nei prossimi 28 giorni lo dice', async () => {
    await visit(AGENDA);
    assert.equal(text(outlet.querySelector('.empty')), 'Nessun evento nei prossimi 28 giorni.');
    assert.equal(days().length, 0);
  });

  it('con soli eventi passati, lontani o nel cestino la pagina è vuota', async () => {
    add(
      event(ID.extra, 'Ieri', { date: '2026-12-09', participants: [ME] }),
      event(ID.more, 'Tra un mese', { date: '2027-01-07', participants: [ME] }),
      teamEvent({ deleted_at: '2026-12-09T10:00:00Z' }),
    );
    await visit(AGENDA);
    assert.equal(text(outlet.querySelector('.empty')), 'Nessun evento nei prossimi 28 giorni.');
  });

  it('in «Solo i miei» senza eventi miei dice che non partecipo a nessun evento', async () => {
    add(singleEvent());
    await visit(MINE);
    assert.equal(text(outlet.querySelector('.empty')), 'Non partecipi a nessun evento nei prossimi 28 giorni.');
  });
});

describe('ora italiana', () => {
  for (const [zone, shown] of [
    ['Europe/Rome', false],
    ['Europe/Berlin', true],
    ['America/New_York', true],
    ['UTC', true],
  ]) {
    it(`con il fuso ${zone} la nota «Orari in ora italiana» ${shown ? 'compare' : 'non compare'}`, async () => {
      const tz = process.env.TZ;
      process.env.TZ = zone;
      try {
        const body = await visit(AGENDA);
        assert.equal(/Orari in ora italiana\./.test(body), shown);
      } finally {
        if (tz === undefined) delete process.env.TZ;
        else process.env.TZ = tz;
      }
    });
  }
});

describe('aggiornamento dal vivo', () => {
  it('un evento che arriva dal vivo compare senza ricaricare la pagina', async () => {
    add(teamEvent());
    await visit(AGENDA);
    store.applyItem(singleEvent());
    await flush(1);
    assert.deepEqual(allTitles(), ['Riunione con il mentor', 'Esame di Analisi']);
  });

  it('il primo evento che arriva sostituisce la pagina vuota', async () => {
    await visit(AGENDA);
    assert.ok(outlet.querySelector('.empty'));
    store.applyItem(teamEvent());
    await flush(1);
    assert.equal(outlet.querySelector('.empty'), null);
    assert.deepEqual(dayTitles(), ['Oggi']);
  });

  it('un evento spostato o annullato altrove si sposta o sparisce', async () => {
    sample();
    await visit(AGENDA);
    store.applyItem(singleEvent({ version: 2, data: { date: '2026-12-15', start: 540, end: 720, participants: [OTHER] } }));
    await flush(1);
    assert.deepEqual(dayTitles(), ['Oggi', 'Sabato 12 dic', 'Domenica 13 dic', 'Lunedì 14 dic', 'Martedì 15 dic']);
    store.applyItem(teamEvent({ version: 2, deleted_at: '2026-12-10T10:00:00Z' }));
    await flush(1);
    assert.deepEqual(dayTitles(), ['Sabato 12 dic', 'Domenica 13 dic', 'Lunedì 14 dic', 'Martedì 15 dic']);
  });

  it('un nome cambiato tra i membri si aggiorna', async () => {
    sample();
    await visit(AGENDA);
    store.setMembers(members().map((m) => (m.user_id === OTHER ? { ...m, display_name: 'Bruno Neri' } : m)));
    store.emit('members', store.state.members);
    await flush(1);
    assert.equal(plain(eventOf(ID.single).querySelector('.ag-what')), 'Bruno Neri · Esame di Analisi');
  });

  it('le modifiche ad altri tipi di elementi non ridisegnano la pagina', async () => {
    sample();
    await visit(AGENDA);
    const before = outlet.querySelector('.ag-days');
    store.applyItem(item({ id: IDS.idea, kind: 'idea', title: 'Idea alfa', status: 'nuova', data: {} }));
    await flush(1);
    assert.equal(outlet.querySelector('.ag-days'), before);
  });

  it('dopo un aggiornamento il focus resta sul titolo dell evento che lo aveva', async () => {
    sample();
    await visit(AGENDA);
    eventOf(ID.single).querySelector('.item-link').focus();
    store.applyItem(event(ID.extra, 'Nuovo arrivo', { date: TODAY, participants: [ME] }));
    await flush(1);
    assert.equal(document.activeElement.getAttribute('href'), `#/elemento/${ID.single}`);
    assert.ok(outlet.contains(document.activeElement));
  });

  it('uscita dalla pagina, gli eventi che arrivano non la ridisegnano più', async () => {
    await visit(AGENDA);
    await visit('#/squadra/canvas');
    store.applyItem(teamEvent());
    await flush(1);
    assert.equal(outlet.querySelector('.ag-days'), null);
    assert.match(text(outlet), /Team Canvas/);
  });

  it('a mezzanotte la pagina passa al giorno dopo e smette quando si esce', async () => {
    sample();
    mock.timers.reset();
    mock.timers.enable({ apis: ['Date', 'setTimeout'], now: NOW });
    await router.render(AGENDA);
    assert.deepEqual(dayTitles(), ['Oggi', 'Domani', 'Sabato 12 dic', 'Domenica 13 dic', 'Lunedì 14 dic']);
    mock.timers.tick(14 * 3600e3 - 60e3);
    assert.deepEqual(dayTitles()[0], 'Oggi', 'alle 23:59 è ancora giovedì');
    assert.deepEqual(titlesOn('Oggi'), ['Riunione con il mentor']);
    mock.timers.tick(2 * 60e3);
    assert.deepEqual(dayTitles(), ['Oggi', 'Domani', 'Domenica 13 dic', 'Lunedì 14 dic']);
    assert.deepEqual(titlesOn('Oggi'), ['Esame di Analisi']);
    await router.render('#/squadra/canvas');
    mock.timers.tick(24 * 3600e3);
    assert.equal(outlet.querySelector('.ag-days'), null);
  });
});

describe('testo scritto dagli utenti', () => {
  it('titoli, nomi e luoghi malevoli restano testo', async () => {
    store.setMembers(members().map((m) => ({ ...m, display_name: `${m.display_name} ${XSS}` })));
    add(
      event(ID.team, `Riunione ${XSS}`, { date: TODAY, start: 1080, end: 1140, participants: [ME, OTHER], place: XSS }),
      event(ID.single, `Esame ${XSS}`, { date: TODAY, participants: [OTHER], place: `https://example.com/${XSS}` }),
    );
    const body = await visit(AGENDA);
    assert.equal(document.querySelector('img[src="x"]'), null);
    assert.equal(window.__xss, undefined);
    assert.ok(body.includes(`Riunione ${XSS}`));
    assert.ok(body.includes(`Bruno ${XSS} · Esame ${XSS}`));
  });
});
