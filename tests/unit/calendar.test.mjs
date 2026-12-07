import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import {
  BAND_ROWS,
  CALENDAR_VIEWS,
  FALLBACK_COLOR,
  HOME_ZONE,
  MONTH_CHIPS,
  NEW_EVENT_MINUTES,
  SNAP,
  allDayBand,
  bandFit,
  clockParam,
  contrastRatio,
  dayChips,
  hexColor,
  monthCells,
  parseDate,
  parseView,
  periodOf,
  readableTextOn,
  romeNow,
  shiftAnchor,
  slotRange,
  snapMinutes,
  timedLayout,
} from '../../assets/js/calendar.js';
import { UPCOMING_DAYS } from '../../assets/js/agenda.js';
import { addDays, weekdayIndex } from '../../assets/js/availability.js';
import { ME, item } from '../setup/fixtures.mjs';

// The pure logic of the agenda calendar (assets/js/calendar.js): Italian wall-clock time, views and periods of the
// address, month grid, side-by-side lanes of the timed events, band of the all-day events, chips of a month day, slots
// picked with a click or a drag, and readable text on a profile colour. Dates are fixed: the switches to and from daylight
// saving time in Italy are on Sunday 28 March and Sunday 31 October 2027.

// "9:15" is 555 minutes from midnight: the cases are written as clocks, as people read them.
const clock = (text) => {
  const [hours, minutes] = text.split(':').map(Number);
  return hours * 60 + minutes;
};

let serial = 0;
const event = (data, over = {}) => {
  serial += 1;
  return item({
    id: `e2000000-0000-4000-8000-${String(serial).padStart(12, '0')}`,
    kind: 'event',
    title: `Evento ${serial}`,
    data: { participants: [ME], ...data },
    ...over,
  });
};
const timed = (title, date, from, to) => event({ date, start: clock(from), end: clock(to) }, { title });
const allDay = (title, date, endDate) => event(endDate ? { date, end_date: endDate } : { date }, { title });

// Runs `fn` with the device in another time zone, then puts the zone back.
function inZone(zone, fn) {
  const saved = process.env.TZ;
  process.env.TZ = zone;
  try {
    return fn();
  } finally {
    if (saved === undefined) delete process.env.TZ;
    else process.env.TZ = saved;
  }
}

// Runs `fn` with the clock of the tests stopped at `instant`.
function at(instant, fn) {
  mock.timers.enable({ apis: ['Date'], now: new Date(instant) });
  try {
    return fn();
  } finally {
    mock.timers.reset();
  }
}

describe('valori fissi del calendario', () => {
  it('le viste sono settimana, mese, giorno ed elenco, in quest ordine', () => {
    assert.deepEqual(CALENDAR_VIEWS, ['settimana', 'mese', 'giorno', 'elenco']);
  });

  it('passo di 15 minuti, nuovo evento di 60, 3 eventi per giorno nel mese, colore di riserva grigio, ora di Roma', () => {
    assert.deepEqual([SNAP, NEW_EVENT_MINUTES, MONTH_CHIPS, FALLBACK_COLOR, HOME_ZONE], [15, 60, 3, '#8a8f98', 'Europe/Rome']);
  });
});

describe('adesso in ora italiana', () => {
  const INSTANTS = [
    ['2027-03-27T22:59:00Z', '2027-03-27', '23:59', 'ultimo minuto del sabato prima dell ora legale'],
    ['2027-03-27T23:00:00Z', '2027-03-28', '0:00', 'mezzanotte della domenica, ancora ora solare'],
    ['2027-03-28T00:59:00Z', '2027-03-28', '1:59', 'ultimo minuto di ora solare'],
    ['2027-03-28T01:00:00Z', '2027-03-28', '3:00', 'le 2 diventano le 3'],
    ['2027-03-28T01:00:59.999Z', '2027-03-28', '3:00', 'i secondi non contano'],
    ['2027-03-28T21:59:00Z', '2027-03-28', '23:59', 'ultimo minuto della domenica in ora legale'],
    ['2027-03-28T22:00:00Z', '2027-03-29', '0:00', 'mezzanotte del lunedì in ora legale'],
    ['2027-10-30T21:59:00Z', '2027-10-30', '23:59', 'ultimo minuto del sabato prima dell ora solare'],
    ['2027-10-30T22:00:00Z', '2027-10-31', '0:00', 'mezzanotte della domenica, ancora ora legale'],
    ['2027-10-31T00:59:00Z', '2027-10-31', '2:59', 'ultimo minuto di ora legale'],
    ['2027-10-31T01:00:00Z', '2027-10-31', '2:00', 'le 3 tornano le 2'],
    ['2027-10-31T22:59:00Z', '2027-10-31', '23:59', 'ultimo minuto della domenica in ora solare'],
    ['2027-10-31T23:00:00Z', '2027-11-01', '0:00', 'mezzanotte del lunedì in ora solare'],
    ['2026-12-31T22:59:00Z', '2026-12-31', '23:59', 'ultimo minuto dell anno'],
    ['2026-12-31T23:00:00Z', '2027-01-01', '0:00', 'capodanno'],
  ];
  for (const [instant, date, time, what] of INSTANTS) {
    it(`alle ${instant} a Roma è il ${date} alle ${time} (${what})`, () => {
      assert.deepEqual(romeNow(new Date(instant)), { date, minutes: clock(time) });
    });
  }

  // 2027-10-30T22:30:00Z: in Rome it is already Sunday 31 at 0:30, elsewhere the device has its own day and hour.
  const ZONES = [
    ['UTC', '2027-10-30', 22],
    ['America/Los_Angeles', '2027-10-30', 15],
    ['Asia/Tokyo', '2027-10-31', 7],
    ['Pacific/Kiritimati', '2027-10-31', 12],
  ];
  for (const [zone, deviceDay, deviceHour] of ZONES) {
    it(`con il dispositivo nel fuso ${zone} conta l ora di Roma, non quella del dispositivo`, () => {
      inZone(zone, () => {
        const instant = new Date('2027-10-30T22:30:00Z');
        const local = `${instant.getFullYear()}-${String(instant.getMonth() + 1).padStart(2, '0')}-${String(instant.getDate()).padStart(2, '0')}`;
        assert.deepEqual([local, instant.getHours()], [deviceDay, deviceHour], 'il dispositivo è davvero in un altro fuso');
        assert.deepEqual(romeNow(instant), { date: '2027-10-31', minutes: 30 });
      });
    });
  }

  it('senza istante usa adesso, e un istante non valido vale adesso', () => {
    at('2027-03-28T01:00:00Z', () => {
      assert.deepEqual(romeNow(), { date: '2027-03-28', minutes: 180 });
      assert.deepEqual(romeNow(new Date('non è una data')), { date: '2027-03-28', minutes: 180 });
      assert.deepEqual(romeNow(null), { date: '2027-03-28', minutes: 180 });
    });
  });

  it('accetta anche i millisecondi di un istante', () => {
    assert.deepEqual(romeNow(Date.parse('2027-10-31T01:00:00Z')), { date: '2027-10-31', minutes: 120 });
  });
});

describe('vista dall indirizzo', () => {
  for (const view of CALENDAR_VIEWS) {
    it(`modo=${view} è la vista ${view} su computer e su telefono`, () => {
      assert.equal(parseView(view), view);
      assert.equal(parseView(view, { phone: false }), view);
      assert.equal(parseView(view, { phone: true }), view);
    });
  }

  const INVALID = [undefined, null, '', 'Settimana', 'MESE', 'week', 'list', ' giorno', 'elenco ', 'anno', 0, 1, ['mese'], {}, true];
  for (const value of INVALID) {
    it(`modo=${JSON.stringify(value)} non vale: settimana su computer, elenco su telefono`, () => {
      assert.equal(parseView(value), 'settimana');
      assert.equal(parseView(value, { phone: false }), 'settimana');
      assert.equal(parseView(value, { phone: true }), 'elenco');
    });
  }

  it('senza opzioni conta come computer', () => {
    assert.equal(parseView(undefined, {}), 'settimana');
  });
});

describe('giorno mostrato dall indirizzo', () => {
  for (const value of ['2026-12-04', '2028-02-29', '2027-03-28', '2027-10-31']) {
    it(`data=${value} si tiene`, () => {
      assert.equal(parseDate(value, new Date('2026-12-04T10:00:00Z')), value);
    });
  }

  const INVALID = [undefined, null, '', 'oggi', '2027-02-29', '2026-13-01', '2026-12-4', '4/12/2026', '2026-12-04T10:00', 20261204];
  for (const value of INVALID) {
    it(`data=${JSON.stringify(value)} non vale: è oggi a Roma`, () => {
      assert.equal(parseDate(value, new Date('2027-03-27T23:30:00Z')), '2027-03-28');
    });
  }

  it('senza istante oggi è quello di adesso a Roma', () => {
    at('2026-12-31T23:30:00Z', () => assert.equal(parseDate('nessuna'), '2027-01-01'));
  });
});

describe('periodo di una vista', () => {
  const PERIODS = [
    ['settimana', '2026-12-04', '2026-11-30', '2026-12-06', 'un venerdì: dal suo lunedì alla domenica'],
    ['settimana', '2026-11-30', '2026-11-30', '2026-12-06', 'un lunedì'],
    ['settimana', '2026-12-06', '2026-11-30', '2026-12-06', 'una domenica'],
    ['settimana', '2027-01-01', '2026-12-28', '2027-01-03', 'a cavallo dell anno'],
    ['settimana', '2027-03-25', '2027-03-22', '2027-03-28', 'con il passaggio all ora legale'],
    ['settimana', '2027-10-31', '2027-10-25', '2027-10-31', 'con il ritorno all ora solare'],
    ['giorno', '2026-12-04', '2026-12-04', '2026-12-04', 'un giorno qualunque'],
    ['giorno', '2027-03-28', '2027-03-28', '2027-03-28', 'la domenica dell ora legale'],
    ['giorno', '2028-02-29', '2028-02-29', '2028-02-29', 'il 29 febbraio'],
    ['mese', '2026-12-04', '2026-11-30', '2027-01-10', 'dicembre 2026: dal lunedì prima del primo, 42 giorni'],
    ['mese', '2027-02-15', '2027-02-01', '2027-03-14', 'un mese che inizia di lunedì'],
    ['mese', '2026-11-30', '2026-10-26', '2026-12-06', 'un mese che inizia di domenica'],
    ['mese', '2028-02-29', '2028-01-31', '2028-03-12', 'febbraio di un anno bisestile'],
    ['mese', '2027-10-01', '2027-09-27', '2027-11-07', 'il mese del ritorno all ora solare'],
    ['elenco', '2026-12-04', '2026-12-04', '2026-12-31', 'dal giorno mostrato, 28 giorni'],
    ['elenco', '2026-12-20', '2026-12-20', '2027-01-16', 'a cavallo dell anno'],
    ['elenco', '2027-03-15', '2027-03-15', '2027-04-11', 'oltre l ora legale'],
  ];
  const LENGTHS = { settimana: 7, giorno: 1, mese: 42, elenco: UPCOMING_DAYS };
  for (const [view, anchor, from, to, what] of PERIODS) {
    it(`${view} del ${anchor} va dal ${from} al ${to} (${what})`, () => {
      const period = periodOf(view, anchor);
      assert.deepEqual([period.from, period.to], [from, to]);
      assert.equal(period.days.length, LENGTHS[view]);
      assert.equal(new Set(period.days).size, LENGTHS[view], 'giorni tutti diversi');
      assert.deepEqual([period.days[0], period.days.at(-1)], [from, to]);
      period.days.slice(1).forEach((day, i) => assert.equal(day, addDays(period.days[i], 1), 'giorni uno dopo l altro'));
    });
  }

  for (const [anchor, days] of [
    ['2027-03-24', ['2027-03-22', '2027-03-23', '2027-03-24', '2027-03-25', '2027-03-26', '2027-03-27', '2027-03-28']],
    ['2027-10-27', ['2027-10-25', '2027-10-26', '2027-10-27', '2027-10-28', '2027-10-29', '2027-10-30', '2027-10-31']],
  ]) {
    it(`la settimana del cambio d ora del ${anchor} ha 7 giorni diversi come le altre`, () => {
      assert.deepEqual(periodOf('settimana', anchor).days, days);
    });
  }

  for (const view of [undefined, '', 'anno', 'Mese']) {
    it(`una vista ${JSON.stringify(view)} conta come la settimana`, () => {
      assert.deepEqual(periodOf(view, '2026-12-04'), periodOf('settimana', '2026-12-04'));
    });
  }

  it('un giorno non valido vale oggi a Roma', () => {
    at('2026-12-31T23:30:00Z', () => {
      assert.deepEqual(periodOf('giorno', '2026-02-30').days, ['2027-01-01']);
      assert.equal(periodOf('settimana', undefined).from, '2026-12-28');
    });
  });
});

describe('periodo prima e dopo', () => {
  const SHIFTS = [
    ['settimana', '2026-12-04', 1, '2026-12-11'],
    ['settimana', '2026-12-04', -1, '2026-11-27'],
    ['settimana', '2026-12-30', 1, '2027-01-06'],
    ['settimana', '2027-01-06', -1, '2026-12-30'],
    ['settimana', '2027-03-24', 1, '2027-03-31'],
    ['settimana', '2027-11-03', -1, '2027-10-27'],
    ['giorno', '2026-12-31', 1, '2027-01-01'],
    ['giorno', '2027-01-01', -1, '2026-12-31'],
    ['giorno', '2027-03-28', 1, '2027-03-29'],
    ['giorno', '2027-03-29', -1, '2027-03-28'],
    ['giorno', '2027-10-31', 1, '2027-11-01'],
    ['giorno', '2028-02-28', 1, '2028-02-29'],
    ['giorno', '2027-02-28', 1, '2027-03-01'],
    ['giorno', '2028-03-01', -1, '2028-02-29'],
    ['mese', '2027-01-31', 1, '2027-02-01'],
    ['mese', '2027-01-31', -1, '2026-12-01'],
    ['mese', '2027-03-31', -1, '2027-02-01'],
    ['mese', '2028-01-31', 1, '2028-02-01'],
    ['mese', '2028-02-29', 1, '2028-03-01'],
    ['mese', '2028-03-31', -1, '2028-02-01'],
    ['mese', '2026-12-15', 1, '2027-01-01'],
    ['mese', '2027-01-10', -1, '2026-12-01'],
    ['mese', '2027-01-01', -1, '2026-12-01'],
    ['elenco', '2026-12-04', 1, '2027-01-01'],
    ['elenco', '2026-12-04', -1, '2026-11-06'],
    ['elenco', '2027-03-15', 1, '2027-04-12'],
  ];
  for (const [view, anchor, step, expected] of SHIFTS) {
    it(`${view} del ${anchor}, ${step > 0 ? 'dopo' : 'prima'}: ${expected}`, () => {
      assert.equal(shiftAnchor(view, anchor, step), expected);
    });
  }

  for (const view of ['settimana', 'giorno', 'elenco']) {
    it(`nella vista ${view} il periodo dopo comincia il giorno dopo la fine, anche ai cambi d ora`, () => {
      for (const start of ['2027-03-15', '2027-10-20', '2026-12-25']) {
        for (let i = 0; i < 14; i += 1) {
          const anchor = addDays(start, i);
          const next = periodOf(view, shiftAnchor(view, anchor, 1));
          const back = periodOf(view, shiftAnchor(view, anchor, -1));
          assert.equal(next.from, addDays(periodOf(view, anchor).to, 1), `dopo ${anchor}`);
          assert.equal(back.to, addDays(periodOf(view, anchor).from, -1), `prima di ${anchor}`);
        }
      }
    });
  }

  it('nella vista mese ogni giorno del mese porta al primo del mese dopo e di quello prima', () => {
    for (let day = '2028-02-01'; day <= '2028-02-29'; day = addDays(day, 1)) {
      assert.deepEqual([shiftAnchor('mese', day, -1), shiftAnchor('mese', day, 1)], ['2028-01-01', '2028-03-01'], day);
    }
  });

  for (const step of [0, NaN, 0.5, '1', undefined]) {
    it(`un passo ${typeof step === 'string' ? JSON.stringify(step) : step} lascia il giorno com è`, () => {
      assert.equal(shiftAnchor('mese', '2027-01-31', step), '2027-01-31');
      assert.equal(shiftAnchor('settimana', '2027-01-31', step), '2027-01-31');
    });
  }

  it('una vista sconosciuta si sposta come la settimana', () => {
    assert.equal(shiftAnchor('anno', '2026-12-04', 1), '2026-12-11');
  });
});

describe('griglia del mese', () => {
  const inMonth = (cells) => cells.map((cell, i) => (cell.inMonth ? i : null)).filter((i) => i !== null);

  for (const anchor of ['2026-12-04', '2027-02-01', '2026-11-15', '2027-08-31', '2028-02-29']) {
    it(`il mese del ${anchor} ha 42 caselle, giorni consecutivi, ogni riga dal lunedì`, () => {
      const cells = monthCells(anchor, '2026-12-04');
      assert.equal(cells.length, 42);
      cells.slice(1).forEach((cell, i) => assert.equal(cell.date, addDays(cells[i].date, 1)));
      for (let row = 0; row < 6; row += 1) assert.equal(weekdayIndex(cells[row * 7].date), 0, `riga ${row + 1}`);
      assert.deepEqual(cells.map((cell) => cell.date), periodOf('mese', anchor).days);
    });
  }

  const MONTHS = [
    ['2027-02-10', 0, 27, 'febbraio 2027 inizia di lunedì: è la prima casella'],
    ['2026-11-15', 6, 35, 'novembre 2026 inizia di domenica: sei giorni di ottobre prima'],
    ['2027-08-31', 6, 36, 'agosto 2027, 31 giorni da domenica: serve la sesta riga'],
    ['2028-02-29', 1, 29, 'febbraio 2028, bisestile'],
    ['2026-12-04', 1, 31, 'dicembre 2026'],
  ];
  for (const [anchor, first, last, what] of MONTHS) {
    it(`${what}: caselle del mese dalla ${first + 1} alla ${last + 1}, le altre spente`, () => {
      const cells = monthCells(anchor, null);
      const indexes = inMonth(cells);
      assert.deepEqual([indexes[0], indexes.at(-1), indexes.length], [first, last, last - first + 1]);
      assert.equal(cells[first].date.slice(8), '01');
      assert.equal(cells[first].date.slice(0, 7), anchor.slice(0, 7));
    });
  }

  it('oggi è segnato solo nella sua casella', () => {
    const cells = monthCells('2026-12-15', '2026-12-04');
    assert.deepEqual(cells.filter((cell) => cell.isToday).map((cell) => cell.date), ['2026-12-04']);
    assert.equal(cells.find((cell) => cell.isToday).inMonth, true);
  });

  it('oggi in una casella spenta è segnato lo stesso', () => {
    const cells = monthCells('2026-11-15', '2026-12-04');
    assert.deepEqual(cells.filter((cell) => cell.isToday).map((cell) => [cell.date, cell.inMonth]), [['2026-12-04', false]]);
  });

  it('oggi fuori dalla griglia non segna nessuna casella', () => {
    assert.deepEqual(monthCells('2027-02-10', '2026-12-04').filter((cell) => cell.isToday), []);
  });

  it('ogni casella ha solo giorno, mese e oggi', () => {
    assert.deepEqual(monthCells('2027-02-10', '2027-02-01')[0], { date: '2027-02-01', inMonth: true, isToday: true });
  });
});

describe('corsie degli eventi con orario in un giorno', () => {
  const DAY = '2026-12-10';
  const LAYOUTS = [
    ['un evento solo occupa tutta la colonna', [['A', '9:00', '10:00']], [['A', 0, 1]]],
    ['due eventi lontani: una corsia ciascuno', [['A', '9:00', '10:00'], ['B', '11:00', '12:00']], [['A', 0, 1], ['B', 0, 1]]],
    ['due eventi che si toccano (fine uguale all inizio) non si sovrappongono', [['A', '9:00', '10:00'], ['B', '10:00', '11:00']], [['A', 0, 1], ['B', 0, 1]]],
    ['due eventi sovrapposti stanno affiancati', [['A', '9:00', '10:00'], ['B', '9:45', '10:30']], [['A', 0, 2], ['B', 1, 2]]],
    ['una catena: il terzo riprende la corsia del primo, due corsie per tutti', [['A', '9:00', '10:00'], ['B', '9:30', '10:30'], ['C', '10:15', '11:00']], [['A', 0, 2], ['B', 1, 2], ['C', 0, 2]]],
    ['una corsia liberata si riusa', [['A', '9:00', '12:00'], ['B', '9:00', '10:00'], ['C', '10:00', '11:00']], [['A', 0, 2], ['B', 1, 2], ['C', 1, 2]]],
    ['tre eventi sovrapposti insieme: tre corsie', [['A', '9:00', '11:00'], ['B', '9:30', '11:00'], ['C', '10:00', '10:15']], [['A', 0, 3], ['B', 1, 3], ['C', 2, 3]]],
    ['gruppi indipendenti: le corsie di uno non stringono l altro', [['A', '9:00', '10:00'], ['B', '9:30', '10:30'], ['C', '14:00', '15:00']], [['A', 0, 2], ['B', 1, 2], ['C', 0, 1]]],
    ['un gruppo che si chiude e uno che si riapre', [['A', '9:00', '10:00'], ['B', '9:00', '10:00'], ['C', '10:00', '11:00'], ['D', '10:30', '11:30'], ['E', '10:30', '11:00']], [['A', 0, 2], ['B', 1, 2], ['C', 0, 3], ['D', 1, 3], ['E', 2, 3]]],
    ['a parità di inizio il più lungo sta a sinistra', [['A', '9:00', '10:00'], ['B', '9:00', '12:00']], [['B', 0, 2], ['A', 1, 2]]],
    ['a parità di orario conta il titolo', [['Beta', '9:00', '10:00'], ['Alfa', '9:00', '10:00']], [['Alfa', 0, 2], ['Beta', 1, 2]]],
    ['il primo e l ultimo quarto d ora del giorno', [['A', '0:00', '0:15'], ['B', '23:45', '24:00']], [['A', 0, 1], ['B', 0, 1]]],
    ['tutto il giorno con orario e un evento dentro', [['A', '0:00', '24:00'], ['B', '23:45', '24:00']], [['A', 0, 2], ['B', 1, 2]]],
  ];
  const shape = (layout) => layout.map(({ event: e, lane, lanes }) => [e.title, lane, lanes]);
  for (const [what, rows, expected] of LAYOUTS) {
    it(`${what}, in qualunque ordine arrivino`, () => {
      const events = rows.map(([title, from, to]) => timed(title, DAY, from, to));
      assert.deepEqual(shape(timedLayout(events, DAY)), expected);
      assert.deepEqual(shape(timedLayout([...events].reverse(), DAY)), expected);
    });
  }

  it('dà l evento stesso con inizio e fine in minuti', () => {
    const first = timed('Apertura', DAY, '0:00', '0:15');
    const last = timed('Chiusura', DAY, '23:45', '24:00');
    const layout = timedLayout([last, first], DAY);
    assert.deepEqual(layout.map(({ event: e, start, end }) => [e, start, end]), [[first, 0, 15], [last, 1425, 1440]]);
  });

  it('solo gli eventi con orario di quel giorno: niente eventi di tutto il giorno, di altri giorni, annullati o rotti', () => {
    const kept = timed('Riunione', DAY, '9:00', '10:00');
    const events = [
      kept,
      timed('Ieri', '2026-12-09', '9:00', '10:00'),
      allDay('Tutto il giorno', DAY),
      allDay('Fiera', '2026-12-09', '2026-12-11'),
      { ...timed('Annullato', DAY, '9:00', '10:00'), deleted_at: '2026-12-01T10:00:00Z' },
      event({ date: DAY, start: 600 }, { title: 'Senza fine' }),
      event({ date: DAY, start: 600, end: 600 }, { title: 'Vuoto' }),
      event({ date: DAY, start: 660, end: 600 }, { title: 'Al contrario' }),
      event({ date: DAY, start: 1440, end: 1455 }, { title: 'Oltre mezzanotte' }),
      event({ date: DAY, start: -15, end: 60 }, { title: 'Prima di mezzanotte' }),
      event({ date: '2026-12-10T09:00', start: 540, end: 600 }, { title: 'Giorno rotto' }),
      { id: 'x', kind: 'event', title: 'Senza dati' },
      null,
      'evento',
    ];
    assert.deepEqual(timedLayout(events, DAY).map(({ event: e }) => e), [kept]);
  });

  for (const [events, day] of [[[], DAY], [null, DAY], [undefined, DAY], [[timed('A', DAY, '9:00', '10:00')], 'giovedì']]) {
    it(`con eventi ${JSON.stringify(events?.length ?? events)} e giorno ${day} non c è niente da disegnare`, () => {
      assert.deepEqual(timedLayout(events, day), []);
    });
  }
});

describe('fascia degli eventi di tutto il giorno', () => {
  const WEEK = periodOf('settimana', '2026-12-07').days; // Monday 7 to Sunday 13 December 2026
  const shape = (band) => band.map(({ event: e, first, span, row, before, after }) => [e.title, first, span, row, before, after]);

  const SPANS = [
    ['un giorno solo, mercoledì', ['A', '2026-12-09'], ['A', 2, 1, 0, false, false]],
    ['da lunedì a domenica esatti', ['A', '2026-12-07', '2026-12-13'], ['A', 0, 7, 0, false, false]],
    ['cominciato la settimana prima: continua prima', ['A', '2026-12-05', '2026-12-08'], ['A', 0, 2, 0, true, false]],
    ['finisce la settimana dopo: continua dopo', ['A', '2026-12-12', '2026-12-15'], ['A', 5, 2, 0, false, true]],
    ['14 giorni da mercoledì 2 a martedì 15: continua prima e dopo', ['A', '2026-12-02', '2026-12-15'], ['A', 0, 7, 0, true, true]],
    ['14 giorni da lunedì 7 a domenica 20: continua dopo', ['A', '2026-12-07', '2026-12-20'], ['A', 0, 7, 0, false, true]],
    ['14 giorni da lunedì 30 novembre a domenica 13: continua prima', ['A', '2026-11-30', '2026-12-13'], ['A', 0, 7, 0, true, false]],
    ['l ultimo giorno della settimana', ['A', '2026-12-13'], ['A', 6, 1, 0, false, false]],
  ];
  for (const [what, [title, date, endDate], expected] of SPANS) {
    it(`${what}`, () => {
      assert.deepEqual(shape(allDayBand([allDay(title, date, endDate)], WEEK)), [expected]);
    });
  }

  const FORTNIGHT = ['A', '2026-12-02', '2026-12-15'];
  const WEEKS = [
    ['2026-11-30', ['A', 2, 5, 0, false, true]],
    ['2026-12-07', ['A', 0, 7, 0, true, true]],
    ['2026-12-14', ['A', 0, 2, 0, true, false]],
  ];
  for (const [monday, expected] of WEEKS) {
    it(`un evento di 14 giorni nella settimana del ${monday} si taglia ai bordi`, () => {
      const [title, date, endDate] = FORTNIGHT;
      assert.deepEqual(shape(allDayBand([allDay(title, date, endDate)], periodOf('settimana', monday).days)), [expected]);
    });
  }

  it('fuori dalla settimana, con orario, annullati o rotti non ci sono', () => {
    const events = [
      allDay('Finisce domenica prima', '2026-12-04', '2026-12-06'),
      allDay('Comincia lunedì dopo', '2026-12-14', '2026-12-16'),
      timed('Con orario', '2026-12-09', '9:00', '10:00'),
      { ...allDay('Annullato', '2026-12-09'), deleted_at: '2026-12-01T10:00:00Z' },
      event({ date: 'mercoledì' }, { title: 'Giorno rotto' }),
      null,
      42,
    ];
    assert.deepEqual(allDayBand(events, WEEK), []);
  });

  const PACKINGS = [
    [
      'eventi che non si toccano stanno sulla stessa riga, quelli che si toccano scendono',
      [['A', '2026-12-07', '2026-12-09'], ['B', '2026-12-08', '2026-12-10'], ['C', '2026-12-10', '2026-12-11'], ['D', '2026-12-12']],
      [['A', 0, 3, 0, false, false], ['B', 1, 3, 1, false, false], ['C', 3, 2, 0, false, false], ['D', 5, 1, 0, false, false]],
    ],
    [
      'un giorno in comune basta a sovrapporsi, giorni vicini no',
      [['A', '2026-12-07', '2026-12-08'], ['B', '2026-12-08', '2026-12-09'], ['C', '2026-12-09', '2026-12-10']],
      [['A', 0, 2, 0, false, false], ['B', 1, 2, 1, false, false], ['C', 2, 2, 0, false, false]],
    ],
    [
      'tre eventi sullo stesso mercoledì: tre righe, il più lungo sopra',
      [['A', '2026-12-07', '2026-12-09'], ['B', '2026-12-09'], ['C', '2026-12-09', '2026-12-11']],
      [['A', 0, 3, 0, false, false], ['C', 2, 3, 1, false, false], ['B', 2, 1, 2, false, false]],
    ],
    [
      'a parità di giorni conta il titolo',
      [['Beta', '2026-12-09'], ['Alfa', '2026-12-09']],
      [['Alfa', 2, 1, 0, false, false], ['Beta', 2, 1, 1, false, false]],
    ],
    [
      'quelli tagliati all inizio si ordinano per durata nella settimana',
      [['Corto', '2026-12-05', '2026-12-07'], ['Lungo', '2026-12-06', '2026-12-10']],
      [['Lungo', 0, 4, 0, true, false], ['Corto', 0, 1, 1, true, false]],
    ],
  ];
  for (const [what, rows, expected] of PACKINGS) {
    it(`${what}, in qualunque ordine arrivino`, () => {
      const events = rows.map(([title, date, endDate]) => allDay(title, date, endDate));
      assert.deepEqual(shape(allDayBand(events, WEEK)), expected);
      assert.deepEqual(shape(allDayBand([...events].reverse(), WEEK)), expected);
    });
  }

  it('nella vista giorno ogni evento è una colonna, e prima e dopo dicono se continua', () => {
    const events = [allDay('Fiera', '2026-12-08', '2026-12-10'), allDay('Compleanno', '2026-12-09'), allDay('Viaggio', '2026-12-09', '2026-12-11')];
    assert.deepEqual(shape(allDayBand(events, ['2026-12-09'])), [
      ['Compleanno', 0, 1, 0, false, false],
      ['Fiera', 0, 1, 1, true, true],
      ['Viaggio', 0, 1, 2, false, true],
    ]);
  });

  it('dà l evento stesso', () => {
    const fair = allDay('Fiera', '2026-12-08', '2026-12-10');
    assert.equal(allDayBand([fair], WEEK)[0].event, fair);
  });

  for (const days of [[], null, undefined, 'settimana', ['lunedì']]) {
    it(`con i giorni ${JSON.stringify(days)} non c è niente da disegnare`, () => {
      assert.deepEqual(allDayBand([allDay('A', '2026-12-09')], days), []);
    });
  }
});

describe('fascia di tutto il giorno con un limite di righe', () => {
  const WEEK = periodOf('settimana', '2026-12-07').days; // Monday 7 to Sunday 13 December 2026
  // n overlapping all-day events from Tuesday 8 to Thursday 10, and one on Saturday 12.
  const overlapping = (n) => [
    ...Array.from({ length: n }, (_, i) => allDay(`Ferie ${String(i + 1).padStart(2, '0')}`, '2026-12-08', '2026-12-10')),
    allDay('Fiera', '2026-12-12'),
  ];
  const fit = (n, rows) => bandFit(allDayBand(overlapping(n), WEEK), WEEK.length, rows);

  it('al massimo 3 righe', () => {
    assert.equal(BAND_ROWS, 3);
  });

  for (const n of [1, 2, 3]) {
    it(`con ${n} eventi sovrapposti si vedono tutti, in ${n} righe, senza +N`, () => {
      const { bars, more, rows } = fit(n);
      assert.equal(bars.length, n + 1);
      assert.equal(rows, n);
      assert.deepEqual(more, [0, 0, 0, 0, 0, 0, 0]);
    });
  }

  for (const [n, hidden] of [
    [4, 2],
    [5, 3],
    [12, 10],
  ]) {
    it(`con ${n} eventi sovrapposti si vedono le prime 2 righe e la terza dice +${hidden} sui giorni che coprono`, () => {
      const { bars, more, rows } = fit(n);
      assert.equal(rows, 3);
      assert.ok(bars.every((bar) => bar.row < 2));
      assert.deepEqual(bars.map((bar) => bar.event.title), ['Ferie 01', 'Ferie 02', 'Fiera']);
      assert.deepEqual(more, [0, hidden, hidden, hidden, 0, 0, 0]);
    });
  }

  it('un evento nascosto conta solo nei giorni che copre davvero', () => {
    const events = [
      allDay('A', '2026-12-07', '2026-12-13'),
      allDay('B', '2026-12-07', '2026-12-13'),
      allDay('E', '2026-12-07', '2026-12-13'),
      allDay('C', '2026-12-07', '2026-12-08'),
      allDay('D', '2026-12-12', '2026-12-13'),
    ];
    const { bars, more, rows } = bandFit(allDayBand(events, WEEK), WEEK.length);
    assert.equal(rows, 3);
    assert.deepEqual(bars.map((bar) => bar.event.title), ['A', 'B']);
    // E (tutta la settimana), C (lunedì e martedì) e D (sabato e domenica) non stanno nelle prime due righe.
    assert.deepEqual(more, [2, 2, 1, 1, 1, 2, 2]);
  });

  it('nella vista giorno, con una colonna sola, conta quanti non stanno', () => {
    const day = ['2026-12-09'];
    const { bars, more, rows } = bandFit(allDayBand(overlapping(6), day), 1);
    assert.equal(rows, 3);
    assert.equal(bars.length, 2);
    assert.deepEqual(more, [4]);
  });

  it('senza eventi non ci sono righe', () => {
    assert.deepEqual(bandFit([], 7), { bars: [], more: [0, 0, 0, 0, 0, 0, 0], rows: 0 });
  });
});

describe('eventi di un giorno nel mese', () => {
  const DAY = '2026-12-10';
  const several = (count) => Array.from({ length: count }, (_, i) => timed(`Evento ${String(i + 1).padStart(2, '0')}`, DAY, `${9 + i}:00`, `${9 + i}:30`));

  for (const [count, shown, more] of [
    [0, 0, 0],
    [1, 1, 0],
    [3, 3, 0],
    [4, 3, 1],
    [5, 3, 2],
    [12, 3, 9],
  ]) {
    it(`con ${count} eventi se ne vedono ${shown} e +${more}`, () => {
      const events = several(count);
      const chips = dayChips(events, DAY);
      assert.deepEqual(chips.shown, events.slice(0, shown));
      assert.equal(chips.more, more);
    });
  }

  it('l ordine è quello dell agenda: tutto il giorno prima, poi per inizio, poi per titolo', () => {
    const dinner = timed('Cena', DAY, '20:00', '22:00');
    const breakfast = timed('Colazione', DAY, '8:00', '9:00');
    const dawn = timed('Alba', DAY, '8:00', '8:30');
    const fair = allDay('Fiera', '2026-12-09', '2026-12-11');
    assert.deepEqual(dayChips([dinner, breakfast, dawn, fair], DAY), { shown: [fair, dawn, breakfast], more: 1 });
  });

  it('un evento di più giorni compare in ognuno dei suoi giorni, e non fuori', () => {
    const fair = allDay('Fiera', '2026-12-09', '2026-12-11');
    for (const day of ['2026-12-09', '2026-12-10', '2026-12-11']) assert.deepEqual(dayChips([fair], day), { shown: [fair], more: 0 }, day);
    for (const day of ['2026-12-08', '2026-12-12']) assert.deepEqual(dayChips([fair], day), { shown: [], more: 0 }, day);
  });

  it('non conta gli eventi annullati né quelli di altri giorni', () => {
    const kept = timed('Riunione', DAY, '9:00', '10:00');
    const gone = { ...timed('Annullato', DAY, '8:00', '9:00'), deleted_at: '2026-12-01T10:00:00Z' };
    assert.deepEqual(dayChips([gone, kept, timed('Domani', '2026-12-11', '9:00', '10:00')], DAY), { shown: [kept], more: 0 });
  });

  for (const [max, shown, more] of [
    [0, 0, 5],
    [1, 1, 4],
    [5, 5, 0],
    [10, 5, 0],
    [-1, 0, 5],
  ]) {
    it(`con un massimo di ${max} su 5 eventi se ne vedono ${shown} e +${more}`, () => {
      const chips = dayChips(several(5), DAY, max);
      assert.deepEqual([chips.shown.length, chips.more], [shown, more]);
    });
  }

  for (const day of ['', null, 'giovedì']) {
    it(`il giorno ${JSON.stringify(day)} non ha eventi`, () => {
      assert.deepEqual(dayChips(several(2), day), { shown: [], more: 0 });
    });
  }
});

describe('minuti al quarto d ora', () => {
  for (const [minutes, expected] of [
    [0, 0],
    [14, 0],
    [14.99, 0],
    [15, 15],
    [29.9, 15],
    [555, 555],
    [569, 555],
    [1424, 1410],
    [1425, 1425],
    [1439, 1425],
    [1440, 1440],
    [1441, 1440],
    [5000, 1440],
    [-1, 0],
    [-100, 0],
    [Infinity, 1440],
    [-Infinity, 0],
    [NaN, 0],
    [undefined, 0],
  ]) {
    it(`${minutes} minuti diventano ${expected}`, () => {
      assert.equal(snapMinutes(minutes), expected);
    });
  }
});

describe('orario di un nuovo evento dalla griglia', () => {
  const span = ({ start, end }) => `${clockParam(start)}-${clockParam(end)}`;
  const CLICKS = [
    [0, '0:00-1:00', 'il primo minuto'],
    [7, '0:00-1:00', 'dentro il primo quarto d ora'],
    [555, '9:15-10:15', 'un quarto d ora esatto'],
    [568.5, '9:15-10:15', 'a metà di un quarto d ora'],
    [1380, '23:00-24:00', 'l ultima ora intera'],
    [1395, '23:15-24:00', 'meno di un ora alla fine: si ferma a mezzanotte'],
    [1425, '23:45-24:00', 'l ultimo quarto d ora'],
    [1439, '23:45-24:00', 'l ultimo minuto'],
    [1440, '23:45-24:00', 'il bordo in fondo'],
    [-30, '0:00-1:00', 'sopra la griglia'],
    [2000, '23:45-24:00', 'sotto la griglia'],
  ];
  for (const [minutes, expected, what] of CLICKS) {
    it(`un clic a ${minutes} minuti (${what}) apre ${expected}`, () => {
      assert.equal(span(slotRange(minutes)), expected);
      assert.equal(span(slotRange(minutes, null)), expected);
    });
  }

  const DRAGS = [
    [545, 650, '9:00-11:00', 'dalle 9:05 alle 10:50: tutti i quarti d ora toccati'],
    [650, 545, '9:00-11:00', 'lo stesso trascinando verso l alto'],
    [560, 565, '9:15-9:30', 'un trascinamento minimo dentro un quarto d ora'],
    [565, 560, '9:15-9:30', 'un trascinamento minimo verso l alto'],
    [600, 600, '10:00-10:15', 'nessun movimento'],
    [540, 599, '9:00-10:00', 'fino all ultimo minuto prima delle 10'],
    [540, 600, '9:00-10:15', 'fino alla riga delle 10, che è già il quarto d ora dopo'],
    [0, 1440, '0:00-24:00', 'tutto il giorno'],
    [1440, 0, '0:00-24:00', 'tutto il giorno verso l alto'],
    [1430, 1440, '23:45-24:00', 'in fondo al giorno'],
    [1440, 1440, '23:45-24:00', 'sul bordo in fondo'],
    [1435, 1400, '23:15-24:00', 'verso l alto dal fondo'],
    [-20, 30, '0:00-0:45', 'da sopra la griglia'],
    [-50, -20, '0:00-0:15', 'tutto sopra la griglia'],
    [1500, 2000, '23:45-24:00', 'tutto sotto la griglia'],
  ];
  for (const [from, to, expected, what] of DRAGS) {
    it(`trascinare da ${from} a ${to} minuti (${what}) apre ${expected}`, () => {
      assert.equal(span(slotRange(from, to)), expected);
    });
  }

  it('qualunque clic o trascinamento resta nel giorno, al quarto d ora, lungo almeno 15 minuti', () => {
    const check = (range, label) => {
      assert.ok(range.start >= 0 && range.end <= 1440, label);
      assert.ok(range.start % 15 === 0 && range.end % 15 === 0, label);
      assert.ok(range.end - range.start >= 15, label);
    };
    for (let a = -30; a <= 1470; a += 7) {
      check(slotRange(a), `clic a ${a}`);
      for (let b = -30; b <= 1470; b += 13) check(slotRange(a, b), `da ${a} a ${b}`);
    }
  });
});

describe('orario nell indirizzo di un nuovo evento', () => {
  for (const [minutes, expected] of [
    [0, '0:00'],
    [15, '0:15'],
    [60, '1:00'],
    [555, '9:15'],
    [600, '10:00'],
    [1425, '23:45'],
    [1440, '24:00'],
    [560, '9:15'],
    [-15, '0:00'],
    [1500, '24:00'],
  ]) {
    it(`${minutes} minuti si scrivono ${expected}`, () => {
      assert.equal(clockParam(minutes), expected);
    });
  }
});

describe('colore esadecimale di un profilo', () => {
  for (const [value, expected] of [
    ['#18794e', '#18794e'],
    ['#F5D90A', '#f5d90a'],
    ['#fff', '#ffffff'],
    ['#ABC', '#aabbcc'],
  ]) {
    it(`${value} è il colore ${expected}`, () => {
      assert.equal(hexColor(value), expected);
    });
  }

  for (const bad of ['', 'rosso', '#12', '#12345', '#1234567', '#gggggg', 'ffffff', ' #ffffff', 'red;background:url(x)', null, undefined, 123, {}]) {
    it(`${JSON.stringify(bad)} non è un colore`, () => {
      assert.equal(hexColor(bad), null);
    });
  }
});

describe('contrasto tra due colori', () => {
  const RATIOS = [
    ['#ffffff', '#000000', 21],
    ['#000000', '#ffffff', 21],
    ['#fff', '#000', 21],
    ['#FFFFFF', '#000', 21],
    ['#777777', '#ffffff', 4.48],
    ['#767676', '#ffffff', 4.54],
    ['#0000ff', '#ffffff', 8.59],
    ['#ff0000', '#ffffff', 4],
    ['#008000', '#ffffff', 5.14],
    ['#4f5bd5', '#4f5bd5', 1],
    ['#8a8f98', '#000000', 6.46],
  ];
  for (const [a, b, expected] of RATIOS) {
    it(`${a} su ${b} contrasta ${expected}:1`, () => {
      assert.equal(Math.round(contrastRatio(a, b) * 100) / 100, expected);
      assert.equal(contrastRatio(a, b), contrastRatio(b, a));
    });
  }

  for (const bad of ['', 'white', '#ggg', '#12345', '#1234567', 'ffffff', ' #ffffff', null, undefined, 0xffffff]) {
    it(`con il colore ${JSON.stringify(bad)} non c è un contrasto`, () => {
      assert.equal(contrastRatio(bad, '#000000'), null);
      assert.equal(contrastRatio('#000000', bad), null);
    });
  }
});

describe('testo leggibile sul colore di un profilo', () => {
  const TEXTS = [
    ['#ffffff', '#000000', 'bianco'],
    ['#ffff00', '#000000', 'giallo'],
    ['#8a8f98', '#000000', 'grigio di riserva'],
    ['#767676', '#000000', 'grigio medio appena più chiaro del punto di svolta'],
    ['#757575', '#ffffff', 'grigio medio appena più scuro del punto di svolta'],
    ['#4f5bd5', '#ffffff', 'blu di Anna'],
    ['#18794e', '#ffffff', 'verde di Bruno'],
    ['#a35a00', '#ffffff', 'arancio di Chiara'],
    ['#0000ff', '#ffffff', 'blu'],
    ['#000000', '#ffffff', 'nero'],
    ['#FFF', '#000000', 'bianco in tre cifre maiuscole'],
  ];
  for (const [color, expected, what] of TEXTS) {
    it(`su ${color} (${what}) il testo è ${expected === '#000000' ? 'nero' : 'bianco'}`, () => {
      assert.equal(readableTextOn(color), expected);
    });
  }

  for (const bad of ['', 'rosso', '#12', '#gggggg', null, undefined, 123, {}]) {
    it(`un colore non valido ${JSON.stringify(bad)} conta come il grigio di riserva: testo nero`, () => {
      assert.equal(readableTextOn(bad), readableTextOn(FALLBACK_COLOR));
      assert.equal(readableTextOn(bad), '#000000');
    });
  }

  it('in tema chiaro e scuro il testo sta sul colore del profilo, almeno 4,5:1 su 4096 colori', () => {
    const hex = (n) => n.toString(16);
    let worst = 21;
    for (let r = 0; r < 16; r += 1) {
      for (let g = 0; g < 16; g += 1) {
        for (let b = 0; b < 16; b += 1) {
          const color = `#${hex(r)}${hex(r)}${hex(g)}${hex(g)}${hex(b)}${hex(b)}`;
          worst = Math.min(worst, contrastRatio(color, readableTextOn(color)));
        }
      }
    }
    assert.ok(worst >= 4.5, `il contrasto peggiore è ${worst}`);
  });
});
