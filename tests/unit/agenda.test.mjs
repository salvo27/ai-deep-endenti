import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DETAILS_MAX,
  EVENT_STEP,
  MAX_PARTICIPANTS,
  MAX_SPAN_DAYS,
  PLACE_MAX,
  UPCOMING_DAYS,
  compareEvents,
  eventBusy,
  eventClock,
  eventDays,
  eventHours,
  eventProblem,
  eventTime,
  isAllDay,
  isTeamEvent,
  packWhen,
  sanitizeEvent,
  unpackWhen,
  upcoming,
  whenText,
  whenValue,
} from '../../assets/js/agenda.js';
import { HOURS, addDays, thisMonday } from '../../assets/js/availability.js';
import { ADVISOR, EVENT_IDS, ME, OTHER, eventItems, item, mondayKey, shiftDay } from '../setup/fixtures.mjs';

// Dates relative to the day the tests run, never fixed against today.
const MONDAY = thisMonday();
const NEXT = addDays(MONDAY, 7);
const DAY = addDays(MONDAY, 2);

// Long texts are named by their length in the test names.
const show = (value) => JSON.stringify(typeof value === 'string' && value.length > 40 ? `${value.length} caratteri` : value);

const person = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const people = (count) => Array.from({ length: count }, (_, i) => person(i + 1));

let serial = 0;
const event = (data, over = {}) => {
  serial += 1;
  return item({ id: `e1000000-0000-4000-8000-${String(serial).padStart(12, '0')}`, kind: 'event', title: `Evento ${serial}`, data, ...over });
};

describe('valori ammessi di un evento', () => {
  it('i limiti sono quelli del database', () => {
    assert.deepEqual(
      [EVENT_STEP, MAX_PARTICIPANTS, MAX_SPAN_DAYS, PLACE_MAX, DETAILS_MAX, UPCOMING_DAYS],
      [15, 30, 13, 200, 2000, 28],
    );
  });

  for (const [value, expected] of [
    [0, 0],
    [15, 15],
    [1080, 1080],
    [1425, 1425],
    [1440, 1440],
    ['1080', 1080],
    [-15, null],
    [1455, null],
    [1081, null],
    [1094, null],
    [1080.5, null],
    ['', null],
    ['18:00', null],
    [null, null],
    [undefined, null],
    [true, null],
  ]) {
    it(`l'orario ${JSON.stringify(value)} vale ${expected}`, () => {
      assert.equal(eventTime(value), expected);
    });
  }
});

describe('sanitizeEvent', () => {
  it('tiene un evento con orario completo così com è', () => {
    const data = { date: DAY, start: 1080, end: 1140, participants: [ME, OTHER], place: 'Aula 3', details: 'Portare il libro\nE le domande' };
    assert.deepEqual(sanitizeEvent(data), data);
  });

  it('tiene un evento di più giorni senza orario', () => {
    const data = { date: DAY, end_date: addDays(DAY, 2), participants: [ME] };
    assert.deepEqual(sanitizeEvent(data), data);
  });

  it('scarta le chiavi che il database rifiuta', () => {
    const clean = sanitizeEvent({ date: DAY, participants: [ME], when: `${DAY}|||`, title: 'x', status: 'aperto', busy: { lun: [9] }, __proto__: { polluted: true } });
    assert.deepEqual(clean, { date: DAY, participants: [ME] });
    assert.equal({}.polluted, undefined);
  });

  for (const raw of [null, undefined, 'evento', 42, [], [{ date: '2026-12-10' }], true]) {
    it(`da ${JSON.stringify(raw)} resta un evento vuoto, senza partecipanti`, () => {
      assert.deepEqual(sanitizeEvent(raw), { participants: [] });
    });
  }

  for (const [date, kept] of [
    ['2026-12-10', true],
    ['2028-02-29', true],
    ['2026-02-29', false],
    ['2026-02-30', false],
    ['2026-12-1', false],
    ['2026-12-10T10:00:00Z', false],
    [' 2026-12-10', false],
    ['', false],
    [20261210, false],
    [null, false],
  ]) {
    it(`il giorno ${JSON.stringify(date)} ${kept ? 'resta' : 'si scarta'}`, () => {
      assert.equal(sanitizeEvent({ date, participants: [ME] }).date, kept ? date : undefined);
    });
  }

  for (const [start, end, kept] of [
    [0, 15, true],
    [0, 1440, true],
    [1425, 1440, true],
    [1080, 1140, true],
    [1080, 1095, true],
    ['1080', '1140', true],
    [1080, 1080, false],
    [1140, 1080, false],
    [1440, 1455, false],
    [1425, 1455, false],
    [-15, 60, false],
    [1081, 1140, false],
    [1080, 1141, false],
    [1080.5, 1140, false],
    [1080, undefined, false],
    [undefined, 1140, false],
    [1080, '', false],
    [true, 1140, false],
  ]) {
    it(`inizio ${JSON.stringify(start)} e fine ${JSON.stringify(end)}: ${kept ? 'restano' : 'si scartano tutti e due'}`, () => {
      const clean = sanitizeEvent({ date: DAY, start, end, participants: [ME] });
      if (kept) assert.deepEqual([clean.start, clean.end], [Number(start), Number(end)]);
      else assert.deepEqual(['start' in clean, 'end' in clean], [false, false]);
    });
  }

  for (const [days, kept] of [
    [1, true],
    [2, true],
    [12, true],
    [MAX_SPAN_DAYS, true],
    [MAX_SPAN_DAYS + 1, false],
    [30, false],
    [0, false],
    [-1, false],
  ]) {
    it(`l'ultimo giorno ${days} giorni dopo il primo ${kept ? 'resta' : 'si scarta'}`, () => {
      const endDate = addDays(DAY, days);
      assert.equal(sanitizeEvent({ date: DAY, end_date: endDate, participants: [ME] }).end_date, kept ? endDate : undefined);
    });
  }

  it('l ultimo giorno attraversa il mese e l anno come il calendario', () => {
    assert.equal(sanitizeEvent({ date: '2026-12-30', end_date: '2027-01-12', participants: [ME] }).end_date, '2027-01-12');
    assert.equal(sanitizeEvent({ date: '2026-12-30', end_date: '2027-01-13', participants: [ME] }).end_date, undefined);
    assert.equal(sanitizeEvent({ date: '2028-02-28', end_date: '2028-03-12', participants: [ME] }).end_date, '2028-03-12');
    assert.equal(sanitizeEvent({ date: '2028-02-28', end_date: '2028-03-13', participants: [ME] }).end_date, undefined);
  });

  it('un evento con l orario non ha un ultimo giorno', () => {
    const clean = sanitizeEvent({ date: DAY, start: 1080, end: 1140, end_date: addDays(DAY, 1), participants: [ME] });
    assert.deepEqual(clean, { date: DAY, start: 1080, end: 1140, participants: [ME] });
  });

  it('con un orario non valido l evento diventa di tutto il giorno e tiene l ultimo giorno', () => {
    const clean = sanitizeEvent({ date: DAY, start: 1080, end_date: addDays(DAY, 1), participants: [ME] });
    assert.deepEqual(clean, { date: DAY, end_date: addDays(DAY, 1), participants: [ME] });
  });

  it('senza un primo giorno valido l ultimo giorno si scarta', () => {
    assert.deepEqual(sanitizeEvent({ end_date: DAY, participants: [ME] }), { participants: [ME] });
    assert.deepEqual(sanitizeEvent({ date: '2026-02-30', end_date: '2026-03-02', participants: [ME] }), { participants: [ME] });
    assert.deepEqual(sanitizeEvent({ date: DAY, end_date: '2026-02-30', participants: [ME] }), { date: DAY, participants: [ME] });
  });

  it('i partecipanti sono id di persone, una volta sola, nell ordine scelto', () => {
    const clean = sanitizeEvent({ date: DAY, participants: [OTHER, ME, OTHER, 'anna', 42, null, ADVISOR] });
    assert.deepEqual(clean.participants, [OTHER, ME, ADVISOR]);
    for (const raw of [undefined, null, 'x', ME, { a: ME }]) assert.deepEqual(sanitizeEvent({ date: DAY, participants: raw }).participants, [], String(raw));
  });

  for (const [count, kept] of [
    [1, 1],
    [29, 29],
    [MAX_PARTICIPANTS, 30],
    [MAX_PARTICIPANTS + 1, 30],
    [60, 30],
  ]) {
    it(`con ${count} partecipanti ne restano ${kept}, i primi`, () => {
      const list = people(count);
      assert.deepEqual(sanitizeEvent({ date: DAY, participants: list }).participants, list.slice(0, kept));
    });
  }

  for (const [place, expected] of [
    ['Aula 3', 'Aula 3'],
    ['  Aula 3  ', 'Aula 3'],
    ['Via Roma 1\nTorino', 'Via Roma 1 Torino'],
    ['https://meet.example.com/alfa', 'https://meet.example.com/alfa'],
    ['a'.repeat(PLACE_MAX), 'a'.repeat(200)],
    ['a'.repeat(PLACE_MAX + 1), 'a'.repeat(200)],
    ['   ', undefined],
    ['', undefined],
    [42, undefined],
    [null, undefined],
  ]) {
    it(`il luogo ${show(place)} diventa ${show(expected)}`, () => {
      assert.equal(sanitizeEvent({ date: DAY, participants: [ME], place }).place, expected);
    });
  }

  for (const [details, expected] of [
    ['Portare il libro', 'Portare il libro'],
    ['Riga 1\r\nRiga 2', 'Riga 1\nRiga 2'],
    ['  spazi  ', 'spazi'],
    ['a\u0000b', 'ab'],
    ['d'.repeat(DETAILS_MAX), 'd'.repeat(2000)],
    ['d'.repeat(DETAILS_MAX + 1), 'd'.repeat(2000)],
    ['\n\n', undefined],
    [['testo'], undefined],
  ]) {
    it(`i dettagli ${show(details)} diventano ${show(expected)}`, () => {
      assert.equal(sanitizeEvent({ date: DAY, participants: [ME], details }).details, expected);
    });
  }

  it('non cambia i dati che riceve', () => {
    const raw = { date: DAY, start: 1080, end: 1080, participants: [ME, ME], place: ' x ' };
    const copy = structuredClone(raw);
    sanitizeEvent(raw);
    assert.deepEqual(raw, copy);
  });
});

describe('eventProblem', () => {
  for (const [name, data, expected] of [
    ['un evento con giorno e una persona', { date: DAY, participants: [ME] }, null],
    ['un evento con 30 persone', { date: DAY, participants: people(30) }, null],
    ['un evento senza giorno', { participants: [ME] }, 'Scegli il giorno dell\'evento.'],
    ['un evento con un giorno impossibile', { date: '2026-02-30', participants: [ME] }, 'Scegli il giorno dell\'evento.'],
    ['un evento senza partecipanti', { date: DAY, participants: [] }, 'Scegli almeno una persona che partecipa.'],
    ['un evento senza elenco dei partecipanti', { date: DAY }, 'Scegli almeno una persona che partecipa.'],
    ['un evento con 31 persone', { date: DAY, participants: people(31) }, 'Al massimo 30 partecipanti.'],
    ['un evento vuoto', {}, 'Scegli il giorno dell\'evento.'],
    ['nessun dato', null, 'Scegli il giorno dell\'evento.'],
  ]) {
    it(`${name}: ${expected ?? 'nessun problema'}`, () => {
      assert.equal(eventProblem(data), expected);
    });
  }
});

describe('forma di un evento', () => {
  for (const [data, allDay] of [
    [{ date: DAY, start: 1080, end: 1140 }, false],
    [{ date: DAY, start: 0, end: 15 }, false],
    [{ date: DAY }, true],
    [{ date: DAY, end_date: addDays(DAY, 2) }, true],
    [{}, true],
    [null, true],
  ]) {
    it(`${JSON.stringify(data)} ${allDay ? 'è' : 'non è'} di tutto il giorno`, () => {
      assert.equal(isAllDay(data), allDay);
    });
  }

  for (const [count, team] of [
    [0, false],
    [1, false],
    [2, true],
    [30, true],
  ]) {
    it(`con ${count} partecipanti ${team ? 'è' : 'non è'} un evento di squadra`, () => {
      assert.equal(isTeamEvent({ participants: people(count) }), team);
    });
  }

  it('senza dati o senza partecipanti non è un evento di squadra', () => {
    for (const data of [null, undefined, {}, { participants: null }]) assert.equal(isTeamEvent(data), false);
  });
});

describe('giorni di un evento', () => {
  it('un evento di un giorno copre solo quel giorno, con o senza orario', () => {
    assert.deepEqual(eventDays({ date: DAY }), [DAY]);
    assert.deepEqual(eventDays({ date: DAY, start: 1080, end: 1140 }), [DAY]);
  });

  it('un evento di più giorni copre ogni giorno, il primo e l ultimo compresi', () => {
    assert.deepEqual(eventDays({ date: DAY, end_date: addDays(DAY, 2) }), [DAY, addDays(DAY, 1), addDays(DAY, 2)]);
    assert.deepEqual(eventDays({ date: '2026-12-30', end_date: '2027-01-02' }), ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
    assert.deepEqual(eventDays({ date: '2028-02-28', end_date: '2028-03-01' }), ['2028-02-28', '2028-02-29', '2028-03-01']);
    assert.equal(eventDays({ date: DAY, end_date: addDays(DAY, MAX_SPAN_DAYS) }).length, 14);
  });

  it('un ultimo giorno non valido non allunga l evento', () => {
    for (const endDate of [addDays(DAY, MAX_SPAN_DAYS + 1), DAY, addDays(DAY, -1), '2026-02-30', 'domani']) {
      assert.deepEqual(eventDays({ date: DAY, end_date: endDate }), [DAY], endDate);
    }
    assert.deepEqual(eventDays({ date: DAY, start: 600, end: 660, end_date: addDays(DAY, 1) }), [DAY], 'con l orario conta solo il primo giorno');
  });

  it('senza un giorno valido non copre nessun giorno', () => {
    for (const data of [{}, null, { date: '2026-02-30' }, { end_date: DAY }]) assert.deepEqual(eventDays(data), []);
  });
});

describe('ore della griglia della disponibilità occupate da un evento', () => {
  for (const [from, to, start, end, hours] of [
    ['18:30', '19:15', 1110, 1155, [18, 19]],
    ['7:00', '8:30', 420, 510, [8]],
    ['21:45', '23:00', 1305, 1380, [21]],
    ['8:00', '9:00', 480, 540, [8]],
    ['9:00', '9:15', 540, 555, [9]],
    ['9:45', '10:15', 585, 615, [9, 10]],
    ['21:00', '22:00', 1260, 1320, [21]],
    ['7:45', '8:00', 465, 480, []],
    ['6:00', '7:45', 360, 465, []],
    ['22:00', '24:00', 1320, 1440, []],
    ['0:00', '24:00', 0, 1440, HOURS],
  ]) {
    it(`dalle ${from} alle ${to} occupa ${hours.length ? hours.join(', ') : 'nessuna ora'}`, () => {
      assert.deepEqual(eventHours({ date: DAY, start, end }), hours);
    });
  }

  it('un evento di tutto il giorno occupa tutte le ore della griglia', () => {
    assert.deepEqual(eventHours({ date: DAY }), HOURS);
    assert.deepEqual(eventHours({ date: DAY, end_date: addDays(DAY, 3) }), HOURS);
    const hours = eventHours({ date: DAY });
    hours.push(99);
    assert.equal(HOURS.includes(99), false, 'l elenco restituito è una copia');
  });
});

describe('ore impegnate dagli eventi in una settimana', () => {
  const entry = (e) => ({ id: e.id, title: e.title });

  it('ogni partecipante ha sette giorni, con gli eventi per ora', () => {
    const call = event({ date: addDays(MONDAY, 2), start: 1110, end: 1155, participants: [ME, OTHER] }, { title: 'Call fornitore' });
    const busy = eventBusy([call], MONDAY);
    assert.deepEqual([...busy.keys()], [ME, OTHER]);
    for (const id of [ME, OTHER]) {
      const week = busy.get(id);
      assert.equal(week.length, 7);
      assert.ok(week.every((day) => day instanceof Map));
      assert.deepEqual(week.map((day) => [...day.keys()]), [[], [], [18, 19], [], [], [], []]);
      assert.deepEqual(week[2].get(18), [{ id: call.id, title: 'Call fornitore' }]);
      assert.deepEqual(week[2].get(19), [{ id: call.id, title: 'Call fornitore' }]);
    }
    assert.equal(busy.has(ADVISOR), false, 'chi non partecipa non c è');
  });

  it('conta i giorni dal lunedì alla domenica, non quelli prima o dopo', () => {
    const events = [
      event({ date: addDays(MONDAY, -1), start: 600, end: 660, participants: [ME] }, { title: 'Domenica prima' }),
      event({ date: MONDAY, start: 600, end: 660, participants: [ME] }, { title: 'Lunedì' }),
      event({ date: addDays(MONDAY, 6), start: 600, end: 660, participants: [ME] }, { title: 'Domenica' }),
      event({ date: addDays(MONDAY, 7), start: 600, end: 660, participants: [ME] }, { title: 'Lunedì dopo' }),
    ];
    const week = eventBusy(events, MONDAY).get(ME);
    assert.deepEqual(week.map((day) => [...day.values()].flat().map((e) => e.title)), [['Lunedì'], [], [], [], [], [], ['Domenica']]);
    assert.deepEqual(eventBusy(events, NEXT).get(ME)[0].get(10), [entry(events[3])]);
    assert.equal(eventBusy(events, addDays(MONDAY, 14)).size, 0, 'una settimana senza eventi è vuota');
  });

  it('un evento nel cestino non impegna nessuno', () => {
    const trashed = event({ date: MONDAY, start: 600, end: 660, participants: [ME] }, { deleted_at: '2026-10-15T10:00:00Z' });
    assert.equal(eventBusy([trashed], MONDAY).size, 0);
  });

  it('un evento di più giorni impegna tutte le ore di ogni giorno della settimana che copre', () => {
    const fair = event({ date: addDays(MONDAY, 5), end_date: addDays(MONDAY, 8), participants: [OTHER] });
    const thisWeek = eventBusy([fair], MONDAY).get(OTHER);
    assert.deepEqual(thisWeek.map((day) => day.size), [0, 0, 0, 0, 0, HOURS.length, HOURS.length]);
    assert.ok(HOURS.every((hour) => thisWeek[6].get(hour)[0].id === fair.id));
    assert.deepEqual(eventBusy([fair], NEXT).get(OTHER).map((day) => day.size), [HOURS.length, HOURS.length, 0, 0, 0, 0, 0]);
    const before = event({ date: addDays(MONDAY, -3), end_date: addDays(MONDAY, 1), participants: [OTHER] });
    assert.deepEqual(eventBusy([before], MONDAY).get(OTHER).map((day) => day.size), [HOURS.length, HOURS.length, 0, 0, 0, 0, 0]);
  });

  it('due eventi nella stessa ora si elencano tutti, prima quelli di tutto il giorno, poi per inizio e per titolo', () => {
    const late = event({ date: MONDAY, start: 615, end: 660, participants: [ME] }, { title: 'Alfa' });
    const zeta = event({ date: MONDAY, start: 600, end: 660, participants: [ME] }, { title: 'Zeta' });
    const beta = event({ date: MONDAY, start: 600, end: 630, participants: [ME] }, { title: 'beta' });
    const allDay = event({ date: MONDAY, participants: [ME] }, { title: 'Zzz' });
    const hour = eventBusy([late, zeta, beta, allDay], MONDAY).get(ME)[0].get(10);
    assert.deepEqual(hour.map((e) => e.title), ['Zzz', 'beta', 'Zeta', 'Alfa']);
    assert.deepEqual(hour, [allDay, beta, zeta, late].map(entry), 'solo id e titolo');
  });

  it('un evento fuori dalle ore della griglia non impegna nessuno', () => {
    const early = event({ date: MONDAY, start: 360, end: 465, participants: [ME] });
    assert.equal(eventBusy([early], MONDAY).size, 0);
  });

  it('senza eventi non c è nessuno', () => {
    assert.equal(eventBusy([], MONDAY).size, 0);
    assert.equal(eventBusy(undefined, MONDAY).size, 0);
    assert.equal(eventBusy(eventItems(), 'lunedì').size, 0, 'senza una settimana valida non c è nessuno');
  });

  it('gli eventi di prova cadono nella settimana in cui girano i test', () => {
    assert.equal(mondayKey(), MONDAY);
    assert.equal(shiftDay(MONDAY, 3), addDays(MONDAY, 3));
    const busy = eventBusy(eventItems(), MONDAY);
    assert.deepEqual([...busy.get(ME)[2].keys()], [18]);
    assert.deepEqual([...busy.get(OTHER)[3].keys()], [9, 10, 11]);
    assert.deepEqual(busy.get(ADVISOR).map((day) => day.size), [0, 0, 0, 0, HOURS.length, HOURS.length, HOURS.length]);
    assert.equal(busy.get(OTHER)[3].get(9)[0].id, EVENT_IDS.single);
  });
});

describe('prossimi eventi', () => {
  const FROM = addDays(MONDAY, 1);
  const titles = (groups) => groups.map(({ date, events }) => [date, events.map((e) => e.title)]);

  it('raggruppa per giorno, dal più vicino, solo i giorni con eventi', () => {
    const a = event({ date: addDays(FROM, 3), start: 600, end: 660, participants: [ME] }, { title: 'Terzo giorno' });
    const b = event({ date: FROM, start: 600, end: 660, participants: [ME] }, { title: 'Oggi' });
    const c = event({ date: addDays(FROM, 3), start: 540, end: 600, participants: [OTHER] }, { title: 'Prima, lo stesso giorno' });
    const groups = upcoming([a, b, c], FROM);
    assert.deepEqual(titles(groups), [
      [FROM, ['Oggi']],
      [addDays(FROM, 3), ['Prima, lo stesso giorno', 'Terzo giorno']],
    ]);
    assert.equal(groups[0].events[0], b, 'gli elementi sono quelli ricevuti');
  });

  it('nello stesso giorno prima gli eventi di tutto il giorno, poi per inizio, poi per titolo come nel dizionario', () => {
    const events = [
      event({ date: FROM, start: 900, end: 960, participants: [ME] }, { title: 'Pomeriggio' }),
      event({ date: FROM, start: 540, end: 600, participants: [ME] }, { title: 'zeta' }),
      event({ date: FROM, start: 540, end: 570, participants: [ME] }, { title: 'Esame' }),
      event({ date: FROM, start: 540, end: 600, participants: [ME] }, { title: 'Èrba' }),
      event({ date: FROM, start: 540, end: 600, participants: [ME] }, { title: 'alfa' }),
      event({ date: FROM, participants: [ME] }, { title: 'Tutto il giorno' }),
      event({ date: FROM, start: 0, end: 60, participants: [ME] }, { title: 'Mezzanotte' }),
    ];
    assert.deepEqual(titles(upcoming(events, FROM)), [[FROM, ['Tutto il giorno', 'Mezzanotte', 'alfa', 'Èrba', 'Esame', 'zeta', 'Pomeriggio']]]);
  });

  it('un evento di più giorni compare in ogni giorno che copre, anche se è iniziato prima', () => {
    const fair = event({ date: addDays(FROM, -2), end_date: addDays(FROM, 1), participants: [ME] }, { title: 'Fiera' });
    const trip = event({ date: addDays(FROM, 5), end_date: addDays(FROM, 7), participants: [ME] }, { title: 'Trasferta' });
    assert.deepEqual(titles(upcoming([trip, fair], FROM)), [
      [FROM, ['Fiera']],
      [addDays(FROM, 1), ['Fiera']],
      [addDays(FROM, 5), ['Trasferta']],
      [addDays(FROM, 6), ['Trasferta']],
      [addDays(FROM, 7), ['Trasferta']],
    ]);
  });

  for (const [offset, shown] of [
    [-1, false],
    [0, true],
    [UPCOMING_DAYS - 1, true],
    [UPCOMING_DAYS, false],
  ]) {
    it(`un evento ${offset} giorni dopo il primo giorno ${shown ? 'compare' : 'non compare'} nei prossimi ${UPCOMING_DAYS} giorni`, () => {
      const e = event({ date: addDays(FROM, offset), start: 600, end: 660, participants: [ME] });
      assert.deepEqual(upcoming([e], FROM).map((group) => group.date), shown ? [addDays(FROM, offset)] : []);
    });
  }

  it('un evento di più giorni che finisce nell ultimo giorno o comincia dopo la finestra si taglia ai bordi', () => {
    const across = event({ date: addDays(FROM, 26), end_date: addDays(FROM, 29), participants: [ME] });
    assert.deepEqual(upcoming([across], FROM).map((group) => group.date), [addDays(FROM, 26), addDays(FROM, 27)]);
  });

  it('il numero di giorni si può scegliere', () => {
    const events = [0, 1, 2].map((offset) => event({ date: addDays(FROM, offset), participants: [ME] }));
    assert.deepEqual(upcoming(events, FROM, 1).map((group) => group.date), [FROM]);
    assert.deepEqual(upcoming(events, FROM, 2).map((group) => group.date), [FROM, addDays(FROM, 1)]);
    assert.deepEqual(upcoming(events, FROM, 0), []);
  });

  it('gli eventi nel cestino e i dati senza giorno non compaiono', () => {
    const events = [
      event({ date: FROM, participants: [ME] }, { deleted_at: '2026-10-15T10:00:00Z' }),
      event({ participants: [ME] }),
      null,
    ];
    assert.deepEqual(upcoming(events, FROM), []);
    assert.deepEqual(upcoming([], FROM), []);
    assert.deepEqual(upcoming(undefined, FROM), []);
    assert.deepEqual(upcoming([event({ date: FROM, participants: [ME] })], 'oggi'), [], 'senza un primo giorno valido non c è niente');
  });

  it('gli eventi di prova: mercoledì, giovedì e tre giorni dal venerdì', () => {
    assert.deepEqual(titles(upcoming(eventItems(), MONDAY)), [
      [addDays(MONDAY, 2), ['Riunione con il mentor']],
      [addDays(MONDAY, 3), ['Esame di Analisi']],
      [addDays(MONDAY, 4), ['Fiera di settore']],
      [addDays(MONDAY, 5), ['Fiera di settore']],
      [addDays(MONDAY, 6), ['Fiera di settore']],
    ]);
    assert.deepEqual(eventItems().map((e) => isTeamEvent(e.data)), [true, false, true]);
  });

  it('il confronto tra eventi è quello dell ordine dei giorni', () => {
    const allDay = { id: 'b', title: 'Zeta', data: { date: FROM } };
    const early = { id: 'a', title: 'Alfa', data: { date: FROM, start: 0, end: 15 } };
    assert.ok(compareEvents(allDay, early) < 0);
    assert.ok(compareEvents(early, allDay) > 0);
    assert.equal(compareEvents(early, { ...early }), 0);
  });
});

describe('quando, in italiano', () => {
  for (const [data, expected] of [
    [{ date: DAY, start: 1080, end: 1140 }, '18:00-19:00'],
    [{ date: DAY, start: 1110, end: 1155 }, '18:30-19:15'],
    [{ date: DAY, start: 0, end: 15 }, '00:00-00:15'],
    [{ date: DAY, start: 540, end: 1440 }, '09:00-24:00'],
    [{ date: DAY }, 'Tutto il giorno'],
    [{}, 'Tutto il giorno'],
    [{ date: '2026-11-30', end_date: '2026-12-02' }, 'Dal 30 nov al 2 dic'],
    [{ date: '2026-12-08', end_date: '2026-12-11' }, 'Dall\'8 dic all\'11 dic'],
    [{ date: '2026-12-01', end_date: '2026-12-03' }, 'Dall\'1 dic al 3 dic'],
    [{ date: '2026-12-30', end_date: '2027-01-01' }, 'Dal 30 dic all\'1 gen'],
    [{ date: DAY, end_date: addDays(DAY, MAX_SPAN_DAYS + 1) }, 'Tutto il giorno'],
  ]) {
    it(`${JSON.stringify(data)} si legge «${expected}»`, () => {
      assert.equal(whenText(data), expected);
    });
  }

  for (const [minutes, expected] of [
    [0, '00:00'],
    [15, '00:15'],
    [1080, '18:00'],
    [1425, '23:45'],
    [1440, '24:00'],
  ]) {
    it(`${minutes} minuti dalla mezzanotte si scrivono ${expected}`, () => {
      assert.equal(eventClock(minutes), expected);
    });
  }

  for (const [packed, expected] of [
    ['2026-12-10|1080|1140|', '10 dic 2026, 18:00-19:00'],
    ['2026-12-10|0|1440|', '10 dic 2026, 00:00-24:00'],
    ['2026-12-10|||', '10 dic 2026, tutto il giorno'],
    ['2026-11-30|||2026-12-02', 'dal 30 nov 2026 al 2 dic 2026'],
    ['2026-12-08|||2026-12-11', 'dall\'8 dic 2026 all\'11 dic 2026'],
    ['|1080|1140|', '18:00-19:00'],
    ['domani', 'domani'],
  ]) {
    it(`nello storico ${JSON.stringify(packed)} si legge «${expected}»`, () => {
      assert.equal(whenValue(packed), expected);
    });
  }
});

describe('giorno e orario come un blocco solo', () => {
  const snapshot = (data) => ({ title: 'Call fornitore', status: null, idea_id: null, data: { ...data, participants: [ME, OTHER], place: 'Aula 3' } });

  for (const [name, data, when] of [
    ['con orario', { date: DAY, start: 1080, end: 1140 }, `${DAY}|1080|1140|`],
    ['dalla mezzanotte', { date: DAY, start: 0, end: 60 }, `${DAY}|0|60|`],
    ['fino a mezzanotte', { date: DAY, start: 1380, end: 1440 }, `${DAY}|1380|1440|`],
    ['di tutto il giorno', { date: DAY }, `${DAY}|||`],
    ['di più giorni', { date: DAY, end_date: addDays(DAY, 13) }, `${DAY}|||${addDays(DAY, 13)}`],
    ['senza giorno', { start: 600, end: 660 }, '|600|660|'],
  ]) {
    it(`un evento ${name} diventa «${when}» e torna com era`, () => {
      const before = snapshot(data);
      const packed = packWhen(before);
      assert.deepEqual(packed, { title: 'Call fornitore', status: null, idea_id: null, data: { participants: [ME, OTHER], place: 'Aula 3', when } });
      assert.deepEqual(unpackWhen(packed), before);
      assert.deepEqual(Object.keys(unpackWhen(packed).data).slice(0, Object.keys(data).length), Object.keys(data), 'giorno e orario tornano in testa');
    });
  }

  it('senza giorno né orario non c è nessun blocco', () => {
    const before = snapshot({});
    assert.deepEqual(packWhen(before), before);
    assert.equal('when' in packWhen(before).data, false);
    assert.deepEqual(unpackWhen(before), before);
  });

  it('non cambia l istantanea che riceve', () => {
    const before = snapshot({ date: DAY, start: 1080, end: 1140 });
    const copy = structuredClone(before);
    const packed = packWhen(before);
    assert.deepEqual(before, copy);
    const packedCopy = structuredClone(packed);
    unpackWhen(packed);
    assert.deepEqual(packed, packedCopy);
  });

  it('un blocco malformato non lascia valori inventati', () => {
    assert.deepEqual(unpackWhen({ data: { when: 'x|a|-5|', participants: [ME] } }).data, { date: 'x', participants: [ME] });
    assert.deepEqual(unpackWhen({ data: { when: 42, participants: [ME] } }).data, { participants: [ME] });
  });

  it('senza istantanea o senza dati restituisce quello che riceve', () => {
    assert.equal(packWhen(null), null);
    assert.equal(unpackWhen(undefined), undefined);
    assert.deepEqual(packWhen({ title: 'x' }), { title: 'x' });
    assert.deepEqual(unpackWhen({ title: 'x' }), { title: 'x' });
  });
});
