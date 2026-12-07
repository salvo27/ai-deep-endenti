import { h, mount } from '../lib/dom.js';
import { isIsoDate } from '../lib/validate.js';
import { addDays, shortDate, weekdayName } from '../availability.js';
import { UPCOMING_DAYS, isTeamEvent, upcoming, whenText } from '../agenda.js';
import { CALENDAR_VIEWS, HOME_ZONE, clockParam, isPhoneScreen, parseView, periodOf, romeNow, shiftAnchor } from '../calendar.js';
import { fieldOf } from '../schema.js';
import { navigate } from '../router.js';
import { canWrite, getItem, itemsOf, memberName, on, state } from '../store.js';
import { tx } from '../i18n/index.js';
import { avatar, button, emptyState, itemLink, memberChip, placeView, tabs } from './components.js';
import { AGENDA_ROUTE } from './event.js';
import { eventDialog, legendView, monthGrid, periodLabel, profileColor, scrollToFirstHour, scrollUnderHeads, timeGrid } from './agenda-calendar.js';

// The Agenda tab of the Squadra page: the events of the project as a calendar by week (Settimana), month (Mese) or
// day (Giorno), or as the list of the next UPCOMING_DAYS days grouped by day (Elenco). An event of two or more people
// is the team's, an event of one person has the colour of their profile. Everyone reads it, advisors included; admins
// and members also start a new event from the hours of the grid. The address keeps what is shown, and every link of the
// page keeps the rest: vista=miei (only my events), modo (the view), data (a day of the period; missing means today).

const t = tx.agenda.page;
const [WEEK, MONTH, DAY, LIST] = CALENDAR_VIEWS;
// The words of the texts for each view (CALENDAR_VIEWS are the words of the address).
const TEXT_KEY = { [WEEK]: 'week', [MONTH]: 'month', [DAY]: 'day', [LIST]: 'list' };
const PARAM = { filter: 'vista', mine: 'miei', view: 'modo', date: 'data' }; // i18n-ignore: address parameters
const NEW_HREF = '#/nuovo/event'; // i18n-ignore: address
const PRIVATE_HREF = '#/squadra/disponibilita?vista=miei'; // i18n-ignore: address
const MINUTE = 60e3;

/** The address of the agenda with these choices: only the ones given, always in the same order. */
function agendaHref({ mine = false, view = null, date = null } = {}) {
  const params = new URLSearchParams();
  if (mine) params.set(PARAM.filter, PARAM.mine);
  if (view) params.set(PARAM.view, view);
  if (date) params.set(PARAM.date, date);
  const search = params.toString();
  return search ? `#${AGENDA_ROUTE}?${search}` : `#${AGENDA_ROUTE}`;
}

const newEventHref = (date, { start, end }) => `/nuovo/event?data=${date}&dalle=${clockParam(start)}&alle=${clockParam(end)}`; // i18n-ignore: address

// The link pressed to change view or period: the page that replaces this one gives it the focus back. Where the new
// page has no such link (a day of the week or of the month that opens Giorno), the focus goes to the period shown.
let focusAfterNavigation = null;
const PERIOD_FOCUS = 'period';

// A click the router follows: the main button with no key that opens the link elsewhere (as router.js decides).
const followed = (event) => !event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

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

// --- Elenco ----------------------------------------------------------------------------------------------------------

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

function listView(events, anchor, today, mine) {
  const days = upcoming(events, anchor);
  if (days.length) return h('div', { class: 'ag-days' }, days.map((day) => dayView(day, today)));
  if (anchor !== today) return emptyState(mine ? t.emptyPeriodMine : t.emptyPeriod);
  return emptyState(mine ? t.emptyMine(UPCOMING_DAYS) : t.empty(UPCOMING_DAYS));
}

// --- The page --------------------------------------------------------------------------------------------------------

export function agendaView(outlet, query, chrome) {
  const mine = query.get(PARAM.filter) === PARAM.mine;
  // What the address says, kept as it is in the links; what is missing is decided here and left out of them.
  const chosenView = CALENDAR_VIEWS.includes(query.get(PARAM.view)) ? query.get(PARAM.view) : null;
  const chosenDate = isIsoDate(query.get(PARAM.date)) ? query.get(PARAM.date) : null;
  const view = parseView(chosenView, { phone: isPhoneScreen() });
  const href = (over) => agendaHref({ mine, view: chosenView, date: chosenDate, ...over });
  let pendingFocus = focusAfterNavigation;
  focusAfterNavigation = null;
  let alive = true;
  let timer = null;
  let today = null;
  let modal = null;
  // A redraw that arrives while a new event is being dragged on the grid waits for the drag to be over.
  let stale = false;
  const picking = () => Boolean(outlet.querySelector('.ag-body[data-picking]'));

  // Times are Italian wall-clock time: "today" and "now" are those of Italy, whatever the zone of the device.
  const openEvent = (id, focusKey) => {
    const event = getItem(id);
    if (!event || event.kind !== 'event' || event.deleted_at) return;
    modal?.close();
    modal = eventDialog(event, {
      writable: canWrite(),
      onClose: () => {
        modal = null;
        // Back on the event; on the period shown when the event is gone meanwhile, never on the bottom of the page.
        if (alive) (outlet.querySelector(`[data-focus="${focusKey}"]`) ?? outlet.querySelector(`[data-focus="${PERIOD_FOCUS}"]`))?.focus({ preventScroll: true });
      },
    });
  };

  const toolbar = () => {
    const filter = tabs(
      [
        ['all', t.views.all],
        ['mine', t.views.mine],
      ],
      mine ? 'mine' : 'all',
      (key) => href({ mine: key === 'mine' }),
      { ariaLabel: t.views.label, className: 'subtabs ag-filter' },
    );
    // The view already shown links to this very address, also when it was chosen by the screen and not written in it:
    // pressing it again changes nothing, as for every tab already open.
    const modes = tabs(
      CALENDAR_VIEWS.map((key) => [key, t.modes[TEXT_KEY[key]]]),
      view,
      (key) => href({ view: key === view && !chosenView ? null : key }),
      { ariaLabel: t.modes.label, className: 'subtabs ag-modes' },
    );
    filter.querySelectorAll('.tab').forEach((link, i) => {
      link.dataset.focus = `filter-${i}`;
    });
    modes.querySelectorAll('.tab').forEach((link, i) => {
      link.dataset.focus = `mode-${CALENDAR_VIEWS[i]}`;
    });
    return h('div', { class: 'ag-toolbar' }, filter, modes);
  };

  const periodNav = (anchor, label) => {
    const key = TEXT_KEY[view];
    const words = (texts) => (typeof texts[key] === 'function' ? texts[key](UPCOMING_DAYS) : texts[key]);
    const link = (which, target, content, ariaLabel) =>
      h('a', { class: ['btn', 'btn-ghost', 'btn-small', `ag-${which}`], href: target, 'aria-label': ariaLabel, dataset: { replace: '', focus: `nav-${which}` } }, content);
    return h(
      'div',
      { class: 'ag-nav', role: 'group', 'aria-label': t.nav.label },
      h(
        'div',
        { class: 'ag-nav-links' },
        link('prev', href({ date: shiftAnchor(view, anchor, -1) }), '‹', words(t.nav.previous)),
        link('today', href({ date: null }), t.today),
        link('next', href({ date: shiftAnchor(view, anchor, 1) }), '›', words(t.nav.next)),
      ),
      h('h2', { class: 'ag-period', tabindex: '-1', dataset: { focus: PERIOD_FOCUS } }, label),
    );
  };

  const calendar = (events, anchor, now, writable) => {
    const period = periodOf(view, anchor);
    const dayHref = (day) => href({ view: DAY, date: day });
    if (view === MONTH) return monthGrid({ anchor, events, today, dayHref });
    return timeGrid({
      days: period.days,
      events,
      today,
      now,
      dayHref: view === WEEK ? dayHref : null,
      moreHref: (day) => href({ view: LIST, date: day }),
      onPick: writable ? (date, range) => navigate(newEventHref(date, range)) : null,
      onIdle: () => {
        if (stale) render();
      },
    });
  };

  const render = () => {
    if (!alive) return;
    stale = false;
    const active = outlet.contains(document.activeElement) ? document.activeElement?.dataset?.focus : null;
    const fromLink = active ? null : pendingFocus;
    pendingFocus = null;
    const scroller = outlet.querySelector('.ag-scroll');
    const scrolled = scroller ? [scroller.scrollTop, scroller.scrollLeft] : null;
    const now = romeNow();
    today = now.date;
    const anchor = chosenDate ?? today;
    const me = state.user?.id;
    const events = itemsOf('event').filter((event) => !mine || participantsOf(event).includes(me));
    const writable = canWrite();
    const actions = writable ? [button(t.newEvent, { kind: 'primary', iconName: 'plus', href: NEW_HREF })] : [];
    const body = view === LIST ? listView(events, anchor, today, mine) : calendar(events, anchor, now.minutes, writable);
    const content = h(
      'div',
      { class: 'tab-body stack' },
      h('p', { class: 'muted' }, t.intro, ' ', h('a', { href: PRIVATE_HREF }, t.privateLink)),
      awayFromHome() ? h('p', { class: 'ag-zone small' }, t.zoneNote) : null,
      toolbar(),
      periodNav(anchor, periodLabel(view, periodOf(view, anchor), anchor)),
      view === LIST ? null : legendView(profileColor(me)),
      h('div', { class: 'ag-view', dataset: { view } }, body),
    );
    // An event opens its window; a link that changes view or period hands the focus to the page that replaces this one.
    content.addEventListener('click', (event) => {
      const target = event.target.closest?.('[data-event]');
      if (target) {
        openEvent(target.dataset.event, target.dataset.focus);
        return;
      }
      const link = event.target.closest?.('a[data-replace][data-focus]');
      if (link && followed(event) && link.getAttribute('href') !== location.hash) focusAfterNavigation = link.dataset.focus;
    });
    mount(outlet, ...chrome(actions), content);
    // A live redraw keeps the grid where the reader left it; a new page opens it at the first hour.
    const grid = outlet.querySelector('.ag-scroll');
    if (grid && scrolled) [grid.scrollTop, grid.scrollLeft] = scrolled;
    else if (grid) scrollToFirstHour(grid);
    if (grid) scrollUnderHeads(grid);
    const focusKey = active || fromLink;
    const target = focusKey ? outlet.querySelector(`[data-focus="${focusKey}"]`) : null;
    // What had the focus and is gone (an event cancelled meanwhile, a «+N» no longer needed) hands it to the period shown.
    (target ?? (focusKey ? outlet.querySelector(`[data-focus="${PERIOD_FOCUS}"]`) : null))?.focus({ preventScroll: true });
  };

  // Every minute the line of the current time moves; when the day changes in Italy the whole page is drawn again.
  const tick = () => {
    const now = romeNow();
    if (now.date !== today) redraw();
    else outlet.querySelectorAll('.ag-now').forEach((line) => line.style.setProperty('--now', String(now.minutes)));
  };
  const schedule = () => {
    timer = setTimeout(() => {
      if (!alive) return;
      tick();
      schedule();
    }, MINUTE - (Date.now() % MINUTE) + 100);
  };

  const redraw = () => {
    if (picking()) stale = true;
    else render();
  };

  render();
  schedule();
  const offItem = on('item', ({ item, prev }) => {
    if (item.kind === 'event' || prev?.kind === 'event') redraw();
  });
  const offMembers = on('members', redraw);
  return () => {
    alive = false;
    clearTimeout(timer);
    offItem();
    offMembers();
    modal?.close();
  };
}
