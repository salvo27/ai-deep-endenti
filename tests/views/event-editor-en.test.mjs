import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { useLanguage } from '../setup/language.mjs';
import { setupDom, flush, text, byText, typeInto } from '../setup/dom.mjs';
import { italianWords } from '../setup/italian.mjs';
import { ADVISOR, ME, OTHER, PROJECT, item, members } from '../setup/fixtures.mjs';

// Events of the shared agenda on a device in English: editor, checks, page of an event and conflicts. The events are
// written in English here, so any Italian found can only come from the site. The language is decided when the site
// loads: the modules are imported after the choice.
useLanguage('en');
setupDom();
const { api } = await import('../../assets/js/lib/api.js');
const store = await import('../../assets/js/store.js');
const router = await import('../../assets/js/router.js');
const app = await import('../../assets/js/app.js');
const editor = await import('../../assets/js/views/editor.js');
const merge = await import('../../assets/js/views/merge.js');

const TEAM = 'e0000000-0000-4000-8000-0000000000e1';
const DAYS = 'e0000000-0000-4000-8000-0000000000e2';
const NEW_ID = 'e0000000-0000-4000-8000-0000000000e3';
const DAY = '2026-12-10';
const original = { ...api };
const cleanups = [];
let outlet;

function events() {
  return [
    item({ id: TEAM, kind: 'event', title: 'Call with the mentor', data: { date: '2026-12-09', start: 1080, end: 1140, participants: [ME, OTHER], place: 'https://meet.example.com/x', details: 'Bring the questions' } }),
    item({ id: DAYS, kind: 'event', title: 'Trade fair', data: { date: '2026-12-11', end_date: '2026-12-13', participants: [ME, ADVISOR], place: 'Hall 3' } }),
  ];
}

beforeEach(async () => {
  store.resetStore();
  store.state.user = { id: ME };
  store.setProject({ id: PROJECT, name: 'Northwind', role: 'admin' });
  store.setMembers(members());
  events().forEach((i) => store.applyItem(i));
  localStorage.clear();
  api.listComments = async () => [];
  document.body.querySelectorAll('dialog, .toasts').forEach((d) => d.remove());
  router.clearRoutes();
  app.registerRoutes();
  outlet = document.createElement('main');
  await router.startRouter(outlet, { fallback: app.notFoundView });
});

afterEach(() => {
  while (cleanups.length) cleanups.pop()?.();
  router.stopRouter();
  Object.assign(api, original);
  router.setLeaveGuard(null);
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
  return outlet;
}

// What is read, screen readers included, without the avatars (initials) and the values the people wrote.
function readable(root) {
  const copy = root.cloneNode(true);
  copy.querySelectorAll('.avatar').forEach((el) => el.remove());
  const attributes = [...copy.querySelectorAll('[aria-label],[title],[placeholder]')].flatMap((el) =>
    ['aria-label', 'title', 'placeholder'].map((name) => el.getAttribute(name)).filter(Boolean),
  );
  return [copy.textContent, ...attributes].join(' ');
}
const leftovers = (root) => italianWords(readable(root));
const dialog = () => document.querySelector('dialog');
const fieldOf = (root, label) => [...root.querySelectorAll('.form-grid .field')].find((f) => text(f.querySelector('.field-label')) === label);
const control = (root, label) => fieldOf(root, label).querySelector('input, select, textarea');

describe('editor di un evento in inglese', () => {
  it('un nuovo evento ha il titolo, la nota su chi lo vede e i campi in inglese', () => {
    const page = open({ kind: 'event' }, `data=${DAY}&dalle=18&alle=19`);
    assert.equal(text(page.querySelector('h1')), 'New: Event');
    assert.equal(
      text(page.querySelector('.event-note')),
      'Everyone sees it, advisors included, and it stays in the history even if you cancel it. For private things, mark only the hour in “My busy hours”.',
    );
    assert.deepEqual(
      [...page.querySelectorAll('.form-grid .field-label')].map((l) => text(l)),
      ['Day', 'Start', 'End', 'Last day', 'Participants', 'Place', 'Details'],
    );
    assert.equal(text(control(page, 'Start').selectedOptions[0]), '18:00');
    assert.equal(text(control(page, 'End').querySelector('option[value="1440"]')), '24:00');
    assert.deepEqual(leftovers(page), []);
  });

  it('il link del calendario con i quarti d ora mostra gli orari già scelti, senza parole italiane', () => {
    const page = open({ kind: 'event' }, `data=${DAY}&dalle=9:15&alle=24:00`);
    assert.deepEqual([control(page, 'Start').value, control(page, 'End').value], ['555', '1440']);
    assert.deepEqual([control(page, 'Start'), control(page, 'End')].map((select) => text(select.selectedOptions[0])), ['09:15', '24:00']);
    assert.deepEqual(leftovers(page), []);
  });

  it('modificare un evento ha il suo titolo e nessuna parola italiana', () => {
    const page = open({ id: TEAM });
    assert.equal(text(page.querySelector('h1')), 'Edit: Call with the mentor');
    assert.deepEqual(leftovers(page), []);
  });

  it('un advisor legge in inglese che non può creare eventi', () => {
    store.setMembers(members().map((m) => (m.user_id === ME ? { ...m, role: 'advisor' } : m)));
    assert.equal(text(open({ kind: 'event' }).querySelector('.error-box')), 'Only admins and members can create and edit events. Advisors see them and comment on them.');
  });

  const PROBLEMS = [
    ['without a name', { title: '', place: 'Hall 1' }, 'Fill in "Event name".'],
    ['without a day', { date: '' }, 'Choose the day of the event.'],
    ['with only the start', { start: '1080' }, 'Choose both the start and the end, or leave both empty for an all-day event.'],
    ['with the end at the start', { start: '1080', end: '1080' }, 'The end must come after the start.'],
    ['with a last day and times', { start: '1080', end: '1140', end_date: '2026-12-11' }, 'The last day is only for an all-day event: remove the start and end, or the last day.'],
    ['with the last day on the first', { end_date: DAY }, 'The last day must come after the day of the event.'],
    ['with the last day 14 days later', { end_date: '2026-12-24' }, 'The last day can be at most 13 days after the first.'],
  ];
  for (const [name, values, message] of PROBLEMS) {
    it(`un evento ${name} lo dice in inglese: ${message}`, async () => {
      api.createItem = async () => assert.fail('it must not save');
      const page = open({ kind: 'event' }, `data=${DAY}`);
      typeInto(page.querySelector('.input-title'), values.title ?? 'Call');
      const labels = { date: 'Day', start: 'Start', end: 'End', end_date: 'Last day', place: 'Place' };
      for (const [key, label] of Object.entries(labels)) if (values[key] !== undefined) typeInto(control(page, label), values[key]);
      byText(page, 'button', 'Create').click();
      await flush();
      const shown = text(page.querySelector('.error-box'));
      assert.equal(shown, message);
      assert.deepEqual(italianWords(shown), []);
    });
  }

  it('senza partecipanti lo dice in inglese', async () => {
    const page = open({ kind: 'event' }, `data=${DAY}`);
    typeInto(page.querySelector('.input-title'), 'Call');
    const mine = fieldOf(page, 'Participants').querySelector('input');
    mine.checked = false;
    mine.dispatchEvent(new window.Event('change'));
    byText(page, 'button', 'Create').click();
    await flush();
    assert.equal(text(page.querySelector('.error-box')), 'Choose at least one participant.');
  });

  it('un evento salvato lo annuncia in inglese', async () => {
    api.createItem = async (args) => item({ id: NEW_ID, kind: 'event', title: args.title, data: args.data });
    const page = open({ kind: 'event' }, `data=${DAY}`);
    typeInto(page.querySelector('.input-title'), 'Call');
    byText(page, 'button', 'Create').click();
    await flush(10);
    assert.equal(text(document.querySelector('.toasts')), 'Saved: Event.');
  });
});

describe('pagina di un evento in inglese', () => {
  const row = (label) => [...outlet.querySelectorAll('.event-view .field-view')].find((f) => text(f.querySelector('dt')) === label);

  it('un evento di squadra dice quando, chi, dove e i dettagli in inglese', async () => {
    await visit(`#/elemento/${TEAM}`);
    assert.deepEqual([...outlet.querySelectorAll('.event-view dt')].map((d) => text(d)), ['When', 'Participants', 'Place', 'Details']);
    assert.equal(text(row('When').querySelector('dd')), 'Wednesday 9 Dec 2026, 18:00-19:00');
    assert.equal(text(outlet.querySelector('.kind-eyebrow')), 'Event');
    assert.equal(row('Place').querySelector('a').getAttribute('rel'), 'noopener noreferrer nofollow');
    for (const label of ['Edit', 'Versions']) assert.ok(byText(outlet, '.page-actions .btn', label), label);
    assert.equal(text(outlet.querySelector('.back-link')), 'Back');
    assert.deepEqual(leftovers(outlet), []);
  });

  it('un evento di più giorni e uno di tutto il giorno si leggono in inglese', async () => {
    await visit(`#/elemento/${DAYS}`);
    assert.equal(text(row('When').querySelector('dd')), 'From Friday 11 Dec 2026 to Sunday 13 Dec 2026');
    assert.deepEqual(leftovers(outlet), []);
    store.applyItem(item({ ...store.getItem(DAYS), version: 2, data: { date: DAY, participants: [ME] } }));
    assert.equal(text(row('When').querySelector('dd')), 'Thursday 10 Dec 2026, all day');
  });
});

describe('conflitti su un evento in inglese', () => {
  it('il conflitto su giorno e ora si chiama When e mostra i valori in inglese', async () => {
    const event = store.getItem(TEAM);
    const theirs = item({ ...event, version: 2, updated_by: OTHER, data: { ...event.data, start: 1140, end: 1200 } });
    api.saveItem = async ({ baseVersion, snapshot }) =>
      baseVersion === 1 ? { status: 'conflict', item: theirs } : { status: 'ok', item: item({ ...theirs, version: 3, data: snapshot.data }) };
    const base = { title: event.title, status: null, idea_id: null, data: structuredClone(event.data) };
    const pending = merge.saveWithMerge(event, base, { ...base, data: { ...base.data, date: DAY } }, '');
    await flush();
    const fieldset = dialog().querySelector('fieldset.conflict');
    assert.equal(text(fieldset.querySelector('legend')), 'When');
    assert.deepEqual(
      [...fieldset.querySelectorAll('.conflict-option')].map((o) => [text(o.querySelector('.conflict-option-label')), text(o.lastChild)]),
      [['Your version', '10 Dec 2026, 18:00-19:00'], ['Bruno’s version', '9 Dec 2026, 19:00-20:00']],
    );
    assert.deepEqual(leftovers(dialog()), []);
    byText(dialog(), 'button', 'Cancel').click();
    assert.equal((await pending).cancelled, true);
  });
});
