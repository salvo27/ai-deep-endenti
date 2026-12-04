import { describe, it, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { setupDom, flush, text } from '../setup/dom.mjs';
import { ADVISOR, EVENT_IDS, ME, OTHER, PROJECT, eventItems, item, members } from '../setup/fixtures.mjs';

// The bell and the agenda: only the people taking part in an event hear about it, and only when it is created, moved,
// cancelled or restored. Title, place, details and participants changes stay in the history.

const READ = `notificheLette:${PROJECT}`;
// Monday 7 December 2026: the team event is on Wednesday the 9th, the single one on Thursday the 10th, the fair from
// Friday the 11th to Sunday the 13th.
const MONDAY = '2026-12-07';
const ALL_DAY = 'e0000000-0000-4000-8000-0000000000a1';
const UNKNOWN = 'e0000000-0000-4000-8000-0000000000a2';

let api;
let store;
let notes;
let bellView;
let original;

before(async () => {
  setupDom();
  ({ api } = await import('../../assets/js/lib/api.js'));
  store = await import('../../assets/js/store.js');
  notes = await import('../../assets/js/notifications.js');
  bellView = await import('../../assets/js/views/notifications.js');
  original = { ...api };
});

beforeEach(() => {
  store.resetStore();
  store.state.user = { id: ME };
  store.setProject({ id: PROJECT, name: 'Alfa', role: 'admin' });
  store.setMembers(members());
  eventItems({ monday: MONDAY }).forEach((e) => store.applyItem(e));
  store.applyItem(item({ id: ALL_DAY, kind: 'event', title: 'Giornata di studio', data: { date: '2026-12-10', participants: [OTHER, ME] } }));
  localStorage.clear();
  document.body.querySelectorAll('.toasts, .bell-box').forEach((el) => el.remove());
});

afterEach(() => {
  notes.stopNotifications();
  Object.assign(api, original);
});

const TITLES = { [EVENT_IDS.team]: 'Riunione con il mentor', [EVENT_IDS.single]: 'Esame di Analisi', [EVENT_IDS.days]: 'Fiera di settore', [ALL_DAY]: 'Giornata di studio' };
const rev = (over) => ({
  id: 1,
  item_id: EVENT_IDS.team,
  kind: 'event',
  op: 'update',
  title: TITLES[over.item_id ?? EVENT_IDS.team],
  status: null,
  changed: [],
  author_id: OTHER,
  created_at: '2026-12-01T10:00:00Z',
  ...over,
});
const said = (over) => notes.describeRevision(rev(over))?.text ?? null;

const WHEN = ['date', 'start', 'end', 'end_date'];
const QUIET = [[], ['title'], ['place'], ['details'], ['participants'], ['title', 'place', 'details', 'participants']];

describe('notifiche degli eventi per chi partecipa', () => {
  const team = 'Bruno ha spostato «Riunione con il mentor» a mer 9 dic, 18:00-19:00';
  for (const [op, changed, expected] of [
    ['create', [], 'Bruno ha fissato «Riunione con il mentor» mer 9 dic, 18:00-19:00'],
    ...WHEN.map((key) => ['update', [key], team]),
    ['update', ['start', 'end'], team],
    ['update', ['date', 'title', 'place'], team],
    ['revert', ['date'], team],
    ...QUIET.map((changed) => ['update', changed, null]),
    ['revert', ['title'], null],
    ['delete', [], 'Bruno ha annullato «Riunione con il mentor»'],
    ['restore', [], 'Bruno ha ripristinato «Riunione con il mentor»'],
  ]) {
    it(`${op} con ${changed.join(', ') || 'nessuna chiave'} cambiata ${expected ? `dice «${expected}»` : 'non avvisa'}`, () => {
      assert.equal(said({ op, changed }), expected);
    });
  }

  it('la notifica porta alla pagina dell\'evento e ricorda il tipo', () => {
    const note = notes.describeRevision(rev({ id: 42, op: 'create' }));
    assert.equal(note.href, `#/elemento/${EVENT_IDS.team}`);
    assert.equal(note.id, 'r-42');
    assert.equal(note.kind, 'event');
    assert.equal(note.authorId, OTHER);
  });

  for (const [what, itemId, created, moved] of [
    ['tutto il giorno', ALL_DAY, 'Bruno ha fissato «Giornata di studio» gio 10 dic, tutto il giorno', 'Bruno ha spostato «Giornata di studio» a gio 10 dic, tutto il giorno'],
    ['su più giorni', EVENT_IDS.days, 'Bruno ha fissato «Fiera di settore» dall\'11 dic al 13 dic', 'Bruno ha spostato «Fiera di settore» nei giorni dall\'11 dic al 13 dic'],
  ]) {
    it(`un evento ${what} dice il giorno senza orario`, () => {
      assert.equal(said({ item_id: itemId, op: 'create' }), created);
      assert.equal(said({ item_id: itemId, changed: ['end_date'] }), moved);
    });
  }

  it('un advisor tra i partecipanti riceve le notifiche come gli altri', () => {
    store.state.user = { id: ADVISOR };
    assert.equal(said({ item_id: EVENT_IDS.days, op: 'delete' }), 'Bruno ha annullato «Fiera di settore»');
  });

  it('il giorno e l\'ora sono quelli della revisione quando li porta, se no quelli dell\'evento', () => {
    const data = { date: '2026-12-14', start: 540, end: 600, participants: [ME, OTHER] };
    assert.equal(said({ changed: ['date', 'start', 'end'], data }), 'Bruno ha spostato «Riunione con il mentor» a lun 14 dic, 09:00-10:00');
    assert.equal(said({ changed: ['date'], data: {} }), 'Bruno ha spostato «Riunione con il mentor» a mer 9 dic, 18:00-19:00');
  });

  it('i partecipanti sono quelli dell\'evento di adesso, quelli della revisione solo se l\'evento non è ancora arrivato', () => {
    const data = { date: '2026-12-14', start: 540, end: 600, participants: [OTHER] };
    assert.match(said({ op: 'create', data }), /^Bruno ha fissato/, 'Anna è ancora nell\'evento');
    assert.equal(said({ item_id: UNKNOWN, op: 'create', title: 'Nuovo', data: { ...data, participants: [OTHER, ME] } }), 'Bruno ha fissato «Nuovo» lun 14 dic, 09:00-10:00');
    assert.equal(said({ item_id: UNKNOWN, op: 'create', title: 'Nuovo', data }), null);
    assert.equal(said({ item_id: UNKNOWN, op: 'create', title: 'Nuovo' }), null, 'senza dati non si sa chi partecipa');
  });

  it('un evento senza un giorno leggibile non avvisa della data, ma dell\'annullamento sì', () => {
    store.applyItem(item({ id: UNKNOWN, kind: 'event', title: 'Rotto', data: { participants: [ME] } }));
    assert.equal(said({ item_id: UNKNOWN, op: 'create', title: 'Rotto' }), null);
    assert.equal(said({ item_id: UNKNOWN, op: 'delete', title: 'Rotto' }), 'Bruno ha annullato «Rotto»');
  });
});

describe('notifiche degli eventi per chi non partecipa', () => {
  for (const [op, changed] of [
    ['create', []],
    ...WHEN.map((key) => ['update', [key]]),
    ...QUIET.map((changed) => ['update', changed]),
    ['revert', ['date']],
    ['delete', []],
    ['restore', []],
  ]) {
    it(`${op} con ${changed.join(', ') || 'nessuna chiave'} cambiata non avvisa`, () => {
      assert.equal(said({ item_id: EVENT_IDS.single, op, changed }), null);
    });
  }

  it('chi è stato tolto dall\'evento non sente più niente, anche se la revisione lo nomina', () => {
    store.applyItem(item({ ...eventItems({ monday: MONDAY })[0], version: 2, data: { ...eventItems({ monday: MONDAY })[0].data, participants: [OTHER] } }));
    assert.equal(said({ op: 'delete', data: { date: '2026-12-09', start: 1080, end: 1140, participants: [ME, OTHER] } }), null);
  });
});

describe('campanella con gli eventi', () => {
  it('le proprie modifiche a un evento non avvisano mai, quelle degli altri sì', async () => {
    store.writeLocal(READ, '2026-12-01T09:00:00Z');
    api.activityFeed = async () => ({
      revisions: [
        rev({ id: 1, op: 'create', author_id: ME, created_at: '2026-12-01T10:00:00Z' }),
        rev({ id: 2, changed: ['date'], author_id: ME, created_at: '2026-12-01T10:01:00Z' }),
        rev({ id: 3, op: 'delete', author_id: ME, created_at: '2026-12-01T10:02:00Z' }),
        rev({ id: 4, op: 'restore', author_id: OTHER, created_at: '2026-12-01T10:03:00Z' }),
        rev({ id: 5, changed: ['place'], author_id: OTHER, created_at: '2026-12-01T10:04:00Z' }),
        rev({ id: 6, item_id: EVENT_IDS.single, op: 'create', author_id: OTHER, created_at: '2026-12-01T10:05:00Z' }),
      ],
      comments: [],
    });
    await notes.startNotifications();
    assert.deepEqual(notes.notifications().map((n) => n.text), ['Bruno ha ripristinato «Riunione con il mentor»']);

    store.emit('revision', rev({ id: 7, op: 'create', author_id: ME, created_at: '2026-12-01T11:00:00Z', project_id: PROJECT }));
    assert.equal(notes.unreadCount(), 1, 'nemmeno dal vivo');
  });

  it('dal vivo la revisione basta anche se l\'evento non è ancora arrivato, e la campanella la mostra', async () => {
    store.writeLocal(READ, '2026-12-01T09:00:00Z');
    api.activityFeed = async () => ({ revisions: [], comments: [] });
    const bell = bellView.notificationBell();
    document.body.append(bell);
    await notes.startNotifications();
    const data = { date: '2026-12-15', start: 600, end: 660, participants: [OTHER, ME] };
    store.emit('revision', rev({ id: 8, item_id: UNKNOWN, op: 'create', title: 'Prova generale', data, created_at: '2026-12-01T12:00:00Z', project_id: PROJECT }));
    store.emit('revision', rev({ id: 9, item_id: UNKNOWN, op: 'update', changed: ['participants'], title: 'Prova generale', data, created_at: '2026-12-01T12:05:00Z', project_id: PROJECT }));
    await flush();
    assert.equal(bell.querySelector('.bell-badge').textContent, '1');
    assert.match(text(document.querySelector('.toasts')), /Bruno ha fissato «Prova generale» mar 15 dic, 10:00-11:00/);
    bell.querySelector('button.bell').click();
    assert.ok(bell.querySelector(`.bell-item.is-unread a[href="#/elemento/${UNKNOWN}"]`));
    bell.remove();
  });
});

describe('commenti sugli eventi', () => {
  const comment = (over) => ({ id: 'c0000000-0000-4000-8000-0000000000e1', item_id: EVENT_IDS.team, author_id: OTHER, ai_task: null, created_at: '2026-12-01T10:00:00Z', ...over });
  const heard = (over) => notes.describeComment(comment(over))?.text ?? null;

  for (const [reader, name, itemId, aiTask, expected] of [
    [ME, 'Anna', EVENT_IDS.team, null, 'Bruno ha commentato «Riunione con il mentor»'],
    [ME, 'Anna', EVENT_IDS.team, 'critique', 'Bruno ha salvato una risposta di Claude su «Riunione con il mentor»'],
    [ME, 'Anna', EVENT_IDS.single, null, null],
    [ME, 'Anna', EVENT_IDS.single, 'critique', null],
    [ADVISOR, 'Chiara', EVENT_IDS.days, null, 'Bruno ha commentato «Fiera di settore»'],
    [ADVISOR, 'Chiara', EVENT_IDS.team, null, null],
  ]) {
    const what = aiTask ? 'una risposta di Claude salvata' : 'un commento';
    it(`${what} su «${TITLES[itemId]}» ${expected ? 'avvisa' : 'non avvisa'} ${name}, che ${expected ? 'partecipa' : 'non partecipa'}`, () => {
      store.state.user = { id: reader };
      assert.equal(heard({ item_id: itemId, ai_task: aiTask }), expected);
    });
  }

  it('chi è stato tolto dall\'evento non sente più i commenti', () => {
    const [team] = eventItems({ monday: MONDAY });
    store.applyItem(item({ ...team, version: 2, data: { ...team.data, participants: [OTHER, ADVISOR] } }));
    assert.equal(heard({}), null);
  });

  it('i commenti su una scheda che non è un evento avvisano tutti come prima', () => {
    store.applyItem(item({ id: UNKNOWN, kind: 'decision', title: 'Usare Supabase', status: 'proposta', data: {} }));
    assert.equal(heard({ item_id: UNKNOWN }), 'Bruno ha commentato «Usare Supabase»');
  });

  it('nella campanella arrivano i commenti degli eventi di chi legge, non quelli degli altri eventi, né letti né dal vivo', async () => {
    store.writeLocal(READ, '2026-12-01T09:00:00Z');
    api.activityFeed = async () => ({
      revisions: [],
      comments: [
        comment({ id: 'c0000000-0000-4000-8000-0000000000e2', item_id: EVENT_IDS.single, created_at: '2026-12-01T10:00:00Z' }),
        comment({ id: 'c0000000-0000-4000-8000-0000000000e3', item_id: EVENT_IDS.team, created_at: '2026-12-01T10:01:00Z' }),
      ],
    });
    await notes.startNotifications();
    assert.deepEqual(notes.notifications().map((n) => n.text), ['Bruno ha commentato «Riunione con il mentor»']);

    store.emit('comment', comment({ id: 'c0000000-0000-4000-8000-0000000000e4', item_id: EVENT_IDS.single, created_at: '2026-12-01T11:00:00Z', project_id: PROJECT }));
    assert.equal(notes.unreadCount(), 1, 'il commento dal vivo su un evento di altri non arriva');
    store.emit('comment', comment({ id: 'c0000000-0000-4000-8000-0000000000e5', item_id: EVENT_IDS.days, created_at: '2026-12-01T11:01:00Z', project_id: PROJECT }));
    assert.equal(notes.unreadCount(), 2, 'quello su un evento di chi legge sì');
  });
});
