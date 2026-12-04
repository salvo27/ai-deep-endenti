import { h, mount } from '../lib/dom.js';
import { dayKey } from '../lib/format.js';
import { addDays, shortDate, weekdayName } from '../availability.js';
import { UPCOMING_DAYS, isTeamEvent, upcoming, whenText } from '../agenda.js';
import { fieldOf } from '../schema.js';
import { canWrite, itemsOf, memberName, on, state } from '../store.js';
import { tx } from '../i18n/index.js';
import { avatar, button, emptyState, itemLink, memberChip, placeView, tabs } from './components.js';
import { AGENDA_ROUTE } from './event.js';

// The Agenda tab of the Squadra page: the events of the next UPCOMING_DAYS days, grouped by day. An event of two or
// more people is a card with all of them, an event of one person a lighter row. Everyone reads it, advisors included.

const t = tx.agenda.page;
const ALL_HREF = `#${AGENDA_ROUTE}`;
const MINE_HREF = `${ALL_HREF}?vista=miei`; // i18n-ignore: address
const NEW_HREF = '#/nuovo/event'; // i18n-ignore: address
const PRIVATE_HREF = '#/squadra/disponibilita?vista=miei'; // i18n-ignore: address
// Times are Italian wall-clock time: a reader elsewhere is told so.
const HOME_ZONE = 'Europe/Rome';

// The place, shown without a label that screen readers still hear; a web address at its start is a link (placeView).
const placeLine = (place) =>
  typeof place === 'string' && place ? h('span', { class: 'ag-place' }, h('span', { class: 'sr-only' }, t.placeLabel), ' ', placeView(place)) : null;

const awayFromHome = () => {
  try {
    return new Intl.DateTimeFormat().resolvedOptions().timeZone !== HOME_ZONE;
  } catch {
    return true;
  }
};

const participantsOf = (event) => (Array.isArray(event.data?.participants) ? event.data.participants : []);

function dayTitle(date, today) {
  if (date === today) return t.today;
  if (date === addDays(today, 1)) return t.tomorrow;
  return t.day(weekdayName(date), shortDate(date));
}

// The title links to the event; after a redraw the focus goes back to the same link.
function titleLink(event, date) {
  const link = itemLink(event);
  link.dataset.focus = `${event.id}:${date}`;
  return link;
}

function eventView(event, date) {
  const people = participantsOf(event);
  const when = h('span', { class: 'ag-when' }, whenText(event.data));
  if (isTeamEvent(event.data)) {
    return h(
      'li',
      { class: ['card', 'ag-event', 'ag-team'] },
      h('div', { class: 'ag-head' }, when, h('strong', { class: 'ag-title' }, titleLink(event, date))),
      placeLine(event.data.place),
      h(
        'ul',
        { class: 'ag-people', 'aria-label': fieldOf('event', 'participants').label },
        people.map((id) => h('li', null, memberChip(id))),
      ),
    );
  }
  const [person] = people;
  return h(
    'li',
    { class: ['ag-event', 'ag-single'] },
    when,
    h(
      'span',
      { class: 'ag-what' },
      person ? [h('span', { class: 'ag-avatar', 'aria-hidden': 'true' }, avatar(person, 20)), h('span', { class: 'ag-who' }, memberName(person)), ' · '] : null,
      titleLink(event, date),
    ),
    placeLine(event.data.place),
  );
}

function dayView({ date, events }, today) {
  const id = `ag-day-${date}`;
  return h(
    'section',
    { class: 'ag-day', 'aria-labelledby': id },
    h('h2', { id }, h('time', { datetime: date }, dayTitle(date, today))),
    h('ul', { class: 'ag-list' }, events.map((event) => eventView(event, date))),
  );
}

export function agendaView(outlet, query, chrome) {
  const mine = query.get('vista') === 'miei';
  let alive = true;
  let timer = null;

  const render = () => {
    if (!alive) return;
    const focusKey = outlet.contains(document.activeElement) ? document.activeElement?.dataset?.focus : null;
    const today = dayKey(new Date());
    const me = state.user?.id;
    const events = itemsOf('event').filter((event) => !mine || participantsOf(event).includes(me));
    const days = upcoming(events, today);
    const actions = canWrite() ? [button(t.newEvent, { kind: 'primary', iconName: 'plus', href: NEW_HREF })] : [];
    mount(
      outlet,
      ...chrome(actions),
      h(
        'div',
        { class: 'tab-body stack' },
        h('p', { class: 'muted' }, t.intro(UPCOMING_DAYS), ' ', h('a', { href: PRIVATE_HREF }, t.privateLink)),
        awayFromHome() ? h('p', { class: 'ag-zone small' }, t.zoneNote) : null,
        tabs(
          [
            ['all', t.views.all],
            ['mine', t.views.mine],
          ],
          mine ? 'mine' : 'all',
          (key) => (key === 'mine' ? MINE_HREF : ALL_HREF),
          { ariaLabel: t.views.label, className: 'subtabs' },
        ),
        days.length
          ? h('div', { class: 'ag-days' }, days.map((day) => dayView(day, today)))
          : emptyState(mine ? t.emptyMine(UPCOMING_DAYS) : t.empty(UPCOMING_DAYS)),
      ),
    );
    if (focusKey) outlet.querySelector(`[data-focus="${focusKey}"]`)?.focus();
  };

  // Today and tomorrow move at midnight: the page is drawn again just after it.
  const scheduleMidnight = () => {
    const now = new Date();
    const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 5);
    timer = setTimeout(() => {
      render();
      scheduleMidnight();
    }, next - now);
  };

  render();
  scheduleMidnight();
  const offItem = on('item', ({ item, prev }) => {
    if (item.kind === 'event' || prev?.kind === 'event') render();
  });
  const offMembers = on('members', render);
  return () => {
    alive = false;
    clearTimeout(timer);
    offItem();
    offMembers();
  };
}
