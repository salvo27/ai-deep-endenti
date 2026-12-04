import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { useLanguage } from '../setup/language.mjs';
import { italianWords } from '../setup/italian.mjs';
import { ME, OTHER, eventItems } from '../setup/fixtures.mjs';

// On a device in English: the site language is decided when it loads, so the modules are imported after the choice.
useLanguage('en');
const agenda = await import('../../assets/js/agenda.js');
const { addDays, thisMonday } = await import('../../assets/js/availability.js');
const { formatValue } = await import('../../assets/js/schema.js');
const { language } = await import('../../assets/js/i18n/index.js');

const DAY = addDays(thisMonday(), 2);
const people = (count) => Array.from({ length: count }, (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`);

describe('agenda in inglese', () => {
  it('il sito è in inglese', () => {
    assert.equal(language, 'en');
  });

  for (const [data, expected] of [
    [{ date: DAY, start: 1080, end: 1140 }, '18:00-19:00'],
    [{ date: DAY, start: 540, end: 1440 }, '09:00-24:00'],
    [{ date: DAY }, 'All day'],
    [{ date: '2026-11-30', end_date: '2026-12-02' }, 'From 30 Nov to 2 Dec'],
    [{ date: '2026-12-08', end_date: '2026-12-11' }, 'From 8 Dec to 11 Dec'],
    [{ date: '2026-12-30', end_date: '2027-01-01' }, 'From 30 Dec to 1 Jan'],
  ]) {
    it(`${JSON.stringify(data)} si legge «${expected}»`, () => {
      assert.equal(agenda.whenText(data), expected);
    });
  }

  for (const [packed, expected] of [
    ['2026-12-10|1080|1140|', '10 Dec 2026, 18:00-19:00'],
    ['2026-12-10|||', '10 Dec 2026, all day'],
    ['2026-11-30|||2026-12-02', 'from 30 Nov 2026 to 2 Dec 2026'],
    ['2026-12-08|||2026-12-11', 'from 8 Dec 2026 to 11 Dec 2026'],
  ]) {
    it(`nello storico ${JSON.stringify(packed)} si legge «${expected}», anche come valore di un conflitto`, () => {
      assert.equal(agenda.whenValue(packed), expected);
      assert.equal(formatValue('event', 'data.when', packed), expected);
    });
  }

  for (const [data, expected] of [
    [{ participants: [ME] }, 'Choose the day of the event.'],
    [{ date: DAY, participants: [] }, 'Choose at least one participant.'],
    [{ date: DAY, participants: people(31) }, 'At most 30 participants.'],
    [{ date: DAY, participants: [ME, OTHER] }, null],
  ]) {
    it(`${JSON.stringify(data).slice(0, 60)}: ${expected ?? 'nessun problema'}`, () => {
      assert.equal(agenda.eventProblem(data), expected);
    });
  }

  it('nessuna parola italiana nei testi di giorni, orari e problemi', () => {
    const texts = [
      ...eventItems().map((e) => agenda.whenText(e.data)),
      agenda.whenText({ date: '2027-02-01', end_date: '2027-02-11' }),
      agenda.whenValue('2027-02-01|||2027-02-11'),
      agenda.whenValue('2027-02-01|||'),
      agenda.whenValue('2027-02-01|0|1440|'),
      formatValue('event', 'data.date', '2027-02-01'),
      formatValue('event', 'data.end_date', '2027-02-11'),
      formatValue('event', 'data.start', 1080),
      formatValue('event', 'data.end', 1440),
      ...formatValue('event', 'data.participants', [ME, OTHER]),
      agenda.eventProblem({}),
      agenda.eventProblem({ date: DAY }),
      agenda.eventProblem({ date: DAY, participants: people(31) }),
    ];
    assert.deepEqual(texts.filter((text) => italianWords(text).length).map((text) => `${text} (${italianWords(text).join(', ')})`), []);
  });
});
