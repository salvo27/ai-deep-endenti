import { describe, it, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { useLanguage } from '../setup/language.mjs';
import { setupDom } from '../setup/dom.mjs';
import { italianWords } from '../setup/italian.mjs';
import { ME, OTHER, PROJECT, item, members } from '../setup/fixtures.mjs';

// Su un dispositivo in inglese: la lingua si decide quando il sito si carica, per questo i moduli arrivano dopo la scelta.
useLanguage('en');

let store;
let notes;

const TIMED = 'e0000000-0000-4000-8000-0000000000b1';
const ALL_DAY = 'e0000000-0000-4000-8000-0000000000b2';
const DAYS = 'e0000000-0000-4000-8000-0000000000b3';
const NOT_MINE = 'e0000000-0000-4000-8000-0000000000b4';

before(async () => {
  setupDom();
  store = await import('../../assets/js/store.js');
  notes = await import('../../assets/js/notifications.js');
});

beforeEach(() => {
  store.resetStore();
  store.state.user = { id: ME };
  store.setProject({ id: PROJECT, name: 'Alpha', role: 'admin' });
  store.setMembers(members());
  [
    item({ id: TIMED, kind: 'event', title: 'Supplier call', data: { date: '2026-12-09', start: 1080, end: 1440, participants: [ME, OTHER] } }),
    item({ id: ALL_DAY, kind: 'event', title: 'Study day', data: { date: '2026-12-10', participants: [ME] } }),
    item({ id: DAYS, kind: 'event', title: 'Trade fair', data: { date: '2026-11-30', end_date: '2026-12-02', participants: [ME] } }),
    item({ id: NOT_MINE, kind: 'event', title: 'Exam', data: { date: '2026-12-10', start: 540, end: 720, participants: [OTHER] } }),
  ].forEach((e) => store.applyItem(e));
});

const rev = (over) => ({ id: 1, kind: 'event', op: 'update', status: null, changed: [], author_id: OTHER, created_at: '2026-12-01T10:00:00Z', ...over });
const said = (over) => notes.describeRevision(rev(over))?.text ?? null;

describe('notifiche degli eventi in inglese', () => {
  for (const [what, over, expected] of [
    ['un evento con orario creato', { item_id: TIMED, title: 'Supplier call', op: 'create' }, 'Bruno scheduled “Supplier call” on Wed 9 Dec, 18:00-24:00'],
    ['un evento con orario spostato', { item_id: TIMED, title: 'Supplier call', changed: ['start'] }, 'Bruno moved “Supplier call” to Wed 9 Dec, 18:00-24:00'],
    ['un evento di tutto il giorno creato', { item_id: ALL_DAY, title: 'Study day', op: 'create' }, 'Bruno scheduled “Study day” on Thu 10 Dec, all day'],
    ['un evento di tutto il giorno spostato', { item_id: ALL_DAY, title: 'Study day', changed: ['date'] }, 'Bruno moved “Study day” to Thu 10 Dec, all day'],
    ['un evento su più giorni creato', { item_id: DAYS, title: 'Trade fair', op: 'create' }, 'Bruno scheduled “Trade fair” from 30 Nov to 2 Dec'],
    ['un evento su più giorni spostato', { item_id: DAYS, title: 'Trade fair', changed: ['end_date'] }, 'Bruno moved “Trade fair”, now from 30 Nov to 2 Dec'],
    ['un evento annullato', { item_id: TIMED, title: 'Supplier call', op: 'delete' }, 'Bruno cancelled “Supplier call”'],
    ['un evento ripristinato', { item_id: TIMED, title: 'Supplier call', op: 'restore' }, 'Bruno restored “Supplier call”'],
    ['un evento rinominato', { item_id: TIMED, title: 'Supplier call', changed: ['title'] }, null],
    ['un evento di altri creato', { item_id: NOT_MINE, title: 'Exam', op: 'create' }, null],
  ]) {
    it(`${what}: ${expected ?? 'nessuna notifica'}`, () => {
      const text = said(over);
      assert.equal(text, expected);
      if (text) assert.deepEqual(italianWords(text), []);
    });
  }
});

describe('commenti sugli eventi in inglese', () => {
  const comment = (over) => ({ id: 'c0000000-0000-4000-8000-0000000000f1', author_id: OTHER, ai_task: null, created_at: '2026-12-01T10:00:00Z', ...over });
  for (const [what, over, expected] of [
    ['un commento su un evento di chi legge', { item_id: TIMED }, 'Bruno commented on “Supplier call”'],
    ['una risposta di Claude su un evento di chi legge', { item_id: TIMED, ai_task: 'critique' }, 'Bruno saved an answer from Claude on “Supplier call”'],
    ['un commento su un evento di altri', { item_id: NOT_MINE }, null],
  ]) {
    it(`${what}: ${expected ?? 'nessuna notifica'}`, () => {
      const text = notes.describeComment(comment(over))?.text ?? null;
      assert.equal(text, expected);
      if (text) assert.deepEqual(italianWords(text), []);
    });
  }
});
