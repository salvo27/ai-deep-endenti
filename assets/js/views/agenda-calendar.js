import { h, openModal } from '../lib/dom.js';
import { fmtDate } from '../lib/format.js';
import { icon } from '../lib/icons.js';
import { locale, tx } from '../i18n/index.js';
import { DAY_KEYS, dayName, dayShort, shortDate, weekdayIndex, weekdayName } from '../availability.js';
import { eventClock, isAllDay, isTeamEvent, sanitizeEvent, whenText } from '../agenda.js';
import { CALENDAR_VIEWS, FALLBACK_COLOR, SNAP, allDayBand, bandFit, clockParam, dayChips, hexColor, monthCells, readableTextOn, slotRange, timedLayout } from '../calendar.js';
import { DAY_MINUTES } from '../timesheet.js';
import { KINDS } from '../schema.js';
import { memberById, memberName } from '../store.js';
import { button, memberChip, placeView } from './components.js';
import { eventWhen } from './event.js';

// The grids of the Agenda calendar: Settimana and Giorno (a column per day, the hours from top to bottom, the all-day
// events in a band on top) and Mese (six weeks of days with their first events), the window of an event and the
// legend of its colours. The layout comes from calendar.js; what is drawn here is positioned by CSS variables, in
// minutes, so the 15-minute step of the events is exact at any height of an hour.

const t = tx.agenda.page;
const c = t.calendar;
const [, MONTH, DAY] = CALENDAR_VIEWS;
const HOURS_OF_DAY = Array.from({ length: 24 }, (_, hour) => hour);
// The hour a week or a day opens at, and the height of an hour when the page has no style sheet (the tests).
const FIRST_HOUR = 8;
const HOUR_PX = 60;
// A short event shows its start and title on one line.
const SHORT_MINUTES = 30;
// After a press on the grid the browser sends a click too: it belongs to the press, not to a new choice.
const CLICK_AFTER_PRESS_MS = 1500;
// A press is a drag only once the pointer has moved this far: a hand that trembles across a quarter line still clicks.
const DRAG_PX = 4;
const MOVES = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };

const monthName = new Intl.DateTimeFormat(locale, { month: 'long', timeZone: 'UTC' });
const longDate = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const utc = (day) => new Date(`${day}T00:00:00Z`);
const dayNumber = (day) => String(Number(day.slice(8)));
const dayLabel = (day) => t.day(weekdayName(day), shortDate(day));

/** The period a view shows, in words: «7 dic - 13 dic 2026», «dicembre 2026», «giovedì 10 dicembre 2026». */
export function periodLabel(view, { from, to }, anchor) {
  if (view === MONTH) return t.period.month(monthName.format(utc(anchor)), anchor.slice(0, 4));
  if (view === DAY) return t.period.day(weekdayName(anchor), longDate.format(utc(anchor)));
  return t.period.range(from.slice(0, 4) === to.slice(0, 4) ? shortDate(from) : fmtDate(from), fmtDate(to));
}

/** The profile colour of a person as a hex colour, or the fallback of the avatars when it is missing or not a colour. */
export const profileColor = (userId) => hexColor(memberById(userId)?.color) ?? FALLBACK_COLOR;

// An event on the grid is a button that opens its window. A team event has the accent of the theme; one person's event
// the colour of their profile with black or white text, whichever reads better on it. Its name says what the colour
// says to the eye: when, and whose.
function eventButton(event, { date, className, style = {} }, ...content) {
  const data = event.data ?? {};
  const team = isTeamEvent(data);
  const person = team ? null : data.participants?.[0];
  const color = team ? null : profileColor(person);
  return h(
    'button',
    {
      type: 'button',
      class: ['ag-ev', team ? 'ag-ev-team' : 'ag-ev-single', ...[className].flat()],
      style: team ? style : { ...style, '--ev-bg': color, '--ev-fg': readableTextOn(color) },
      'aria-label': c.event(event.title, whenText(data), team ? c.team : person ? memberName(person) : null),
      dataset: { event: event.id, focus: `ev-${event.id}-${date}` },
    },
    content,
  );
}

// A team event says so also without colour, for who does not tell colours apart and where the default colour of a
// profile looks like the theme's: a small icon of people before its first words. Screen readers skip it: the name of
// the button already says that the event is the team's.
function peopleIcon() {
  const mark = icon('users', 12);
  mark.classList.add('ag-ev-mark');
  return mark;
}

const teamMark = (event) => (isTeamEvent(event.data ?? {}) ? peopleIcon() : null);

/** The legend of the colours: the team's with its icon, and one person's event in a profile colour (mine, as an example). */
export function legendView(myColor) {
  const l = t.legend;
  return h(
    'ul',
    { class: 'ag-legend', 'aria-label': l.label },
    h('li', null, h('span', { class: 'ag-swatch ag-ev-team', 'aria-hidden': 'true' }, peopleIcon()), l.team),
    h('li', null, h('span', { class: 'ag-swatch ag-ev-single', 'aria-hidden': 'true', style: { '--ev-bg': myColor } }), l.single),
  );
}

// --- Settimana and Giorno --------------------------------------------------------------------------------------------

function columnHead(day, today, dayHref) {
  const attrs = { class: ['ag-colhead', day === today && 'is-today'], 'aria-current': day === today ? 'date' : undefined };
  const content = [h('span', { class: 'ag-wd' }, dayShort(DAY_KEYS[weekdayIndex(day)])), ' ', h('span', { class: 'ag-dn' }, dayNumber(day))];
  if (!dayHref) return h('div', { ...attrs, dataset: { date: day } }, content);
  return h('a', { ...attrs, href: dayHref(day), 'aria-label': dayLabel(day), dataset: { date: day, replace: '', focus: `head-${day}` } }, content);
}

// The all-day events, as bars over the columns they cover, one row each where they overlap no other, at most BAND_ROWS
// rows: with more, the last row says «+N altri» on each day with events left out, a link to the list from that day
// (moreHref), where every event of the day is. The empty cell on the left is as tall as every row (--rows): on a phone
// the bars of all rows slide under it alike.
function band(events, days, moreHref) {
  const { bars, more, rows } = bandFit(allDayBand(events, days), days.length);
  if (!rows) return null;
  return h(
    'div',
    { class: 'ag-row ag-band', role: 'group', 'aria-label': c.allDay, style: { '--rows': rows } },
    h('div', { class: 'ag-gutter', 'aria-hidden': 'true' }),
    bars.map(({ event, first, span, row, before, after }) =>
      eventButton(
        event,
        { date: days[first], className: ['ag-bar', before && 'is-before', after && 'is-after'], style: { '--col': first + 2, '--span': span, '--row': row + 1 } },
        h('span', { class: 'ag-ev-title' }, teamMark(event), event.title),
      ),
    ),
    more.map((count, i) =>
      count && moreHref
        ? h(
            'a',
            {
              class: 'ag-more ag-band-more',
              href: moreHref(days[i]),
              style: { '--col': i + 2, '--row': rows },
              'aria-label': c.moreLabel(count, weekdayName(days[i]), shortDate(days[i])),
              dataset: { replace: '', focus: `band-more-${days[i]}` },
            },
            c.more(count),
          )
        : null,
    ),
  );
}

function slotButton(day, hour) {
  const start = hour * 60;
  const { end } = slotRange(start);
  return h('button', {
    type: 'button',
    class: 'ag-slot',
    tabindex: '-1',
    style: { '--start': start },
    'aria-label': c.slot(weekdayName(day), shortDate(day), clockParam(start), clockParam(end)),
    dataset: { hour: String(hour), focus: `slot-${day}-${hour}` },
  });
}

function timedBlock(day, { event, start, end, lane, lanes }) {
  const short = end - start <= SHORT_MINUTES;
  return eventButton(
    event,
    { date: day, className: ['ag-block', short && 'is-short'], style: { '--start': start, '--len': end - start, '--lane': lane, '--lanes': lanes } },
    h('span', { class: 'ag-ev-time' }, teamMark(event), h('span', { class: 'ag-ev-clock' }, short ? eventClock(start) : whenText(event.data))),
    ' ',
    h('span', { class: 'ag-ev-title' }, event.title),
  );
}

function dayColumn(day, { events, today, now, writable }) {
  return h(
    'div',
    { class: ['ag-col', day === today && 'is-today'], role: 'group', 'aria-label': dayLabel(day), dataset: { date: day } },
    writable ? HOURS_OF_DAY.map((hour) => slotButton(day, hour)) : null,
    timedLayout(events, day).map((block) => timedBlock(day, block)),
    day === today && Number.isInteger(now) ? h('div', { class: 'ag-now', 'aria-hidden': 'true', style: { '--now': now } }) : null,
  );
}

// The hours of the grid are one stop of Tab: inside, the arrows move by an hour or by a day, as in a spreadsheet.
function slotKeys(body) {
  const slots = () => [...body.querySelectorAll('.ag-slot')];
  const setActive = (slot) => slots().forEach((el) => el.setAttribute('tabindex', el === slot ? '0' : '-1'));
  const columns = [...body.querySelectorAll('.ag-col')];
  const first = body.querySelector('.ag-col.is-today') || columns[0];
  const start = first?.querySelector(`.ag-slot[data-hour="${FIRST_HOUR}"]`);
  if (start) setActive(start);
  body.addEventListener('focusin', (event) => {
    if (event.target.classList?.contains('ag-slot')) setActive(event.target);
  });
  body.addEventListener('keydown', (event) => {
    const slot = event.target.closest?.('.ag-slot');
    const move = MOVES[event.key];
    if (!slot || !move) return;
    const column = columns[columns.indexOf(slot.closest('.ag-col')) + move[0]];
    const next = column?.querySelector(`.ag-slot[data-hour="${Number(slot.dataset.hour) + move[1]}"]`);
    if (!next) return;
    event.preventDefault();
    next.focus();
  });
}

/**
 * A new event picked on the grid of the hours, for those who can write: a click opens an hour from the quarter clicked,
 * a drag with the mouse or a pen every quarter it passes over, within the day where it started; the keyboard opens the
 * hour of the button. A finger does not drag: it scrolls the grid, and a tap opens an hour from where it touched; a tap
 * of a pen too, through its click (a pen drags where the device lets it, as on a computer's tablet).
 * onPick(date, { start, end }) receives the times in minutes. A drag ends without a choice when the page loses the
 * button (a context menu, as Ctrl+click opens on a Mac, another window, Esc): then the click that may follow is no choice
 * either. While a drag is under way the body carries data-picking, so the page can hold back its redraws, and onIdle is
 * called once it is over, whichever way.
 */
function pickOnGrid(body, onPick, onIdle) {
  let drag = null;
  let pressedAt = null;
  let swallowClick = false;
  const minutesAt = (column, clientY) => {
    const box = column.getBoundingClientRect();
    return box.height > 0 ? ((clientY - box.top) / box.height) * DAY_MINUTES : null;
  };
  const show = (column, range) => {
    let pick = column.querySelector('.ag-pick');
    if (!pick) {
      pick = h('div', { class: 'ag-pick', 'aria-hidden': 'true' });
      column.append(pick);
    }
    pick.style.setProperty('--start', String(range.start));
    pick.style.setProperty('--len', String(range.end - range.start));
    pick.hidden = false;
  };
  const stop = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    window.removeEventListener('blur', onCancel);
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('contextmenu', onCancel, true);
    drag?.column.querySelector('.ag-pick')?.setAttribute('hidden', '');
    delete body.dataset.picking;
    drag = null;
    // After the click that may follow the release, which still belongs to this grid.
    if (typeof onIdle === 'function') setTimeout(onIdle, 0);
  };
  const rangeOf = ({ from, to }) => (to === null ? slotRange(from) : slotRange(from, to));
  // Only the pointer that started the drag moves, ends or cancels it: not a finger on the screen meanwhile.
  const other = (event) => event.pointerId !== drag?.pointerId;
  function onMove(event) {
    if (other(event)) return;
    // No button pressed any more: it was let go where the page could not see it.
    if ((event.buttons & 1) === 0) {
      onCancel();
      return;
    }
    if (drag.to === null && Math.abs(event.clientY - drag.y) < DRAG_PX) return;
    const minutes = minutesAt(drag.column, event.clientY);
    if (minutes === null) return;
    // The same quarter as the press is still a click; once the pointer leaves it, it is a drag, even back.
    if (drag.to === null && Math.floor(minutes / SNAP) === Math.floor(drag.from / SNAP)) return;
    drag.to = minutes;
    show(drag.column, rangeOf(drag));
  }
  function onUp(event) {
    if (other(event)) return;
    const { column, to, pointerType } = drag;
    const range = rangeOf(drag);
    stop();
    // A tap of a pen is opened by its click, as a finger's: on a tablet the browser may send that click after the page
    // has changed, onto whatever the new page has there.
    if (to === null && pointerType !== 'mouse') return;
    pressedAt = event.timeStamp;
    if (column.isConnected) onPick(column.dataset.date, range);
  }
  function onCancel(event) {
    if (!drag || (event?.type === 'pointercancel' && other(event))) return;
    stop();
    swallowClick = true;
  }
  function onKey(event) {
    if (event.key === 'Escape') onCancel();
  }
  body.addEventListener('pointerdown', (event) => {
    swallowClick = false;
    // Ctrl+click is the right click of a Mac: it opens the context menu, not a new event.
    if (event.button !== 0 || event.ctrlKey || event.pointerType === 'touch' || drag) return;
    if (!event.target.closest?.('.ag-slot')) return;
    const column = event.target.closest('.ag-col');
    const minutes = minutesAt(column, event.clientY);
    if (minutes === null) return;
    event.preventDefault();
    drag = { column, from: minutes, to: null, y: event.clientY, pointerId: event.pointerId, pointerType: event.pointerType };
    body.dataset.picking = '';
    show(column, rangeOf(drag));
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('blur', onCancel);
    window.addEventListener('keydown', onKey);
    window.addEventListener('contextmenu', onCancel, true);
  });
  body.addEventListener('click', (event) => {
    const slot = event.target.closest?.('.ag-slot');
    if (!slot) return;
    // The click of a mouse that let go of a drag ended without a choice.
    if (swallowClick && event.detail > 0) {
      swallowClick = false;
      return;
    }
    const pressed = pressedAt;
    pressedAt = null;
    if (pressed !== null && Math.abs(event.timeStamp - pressed) < CLICK_AFTER_PRESS_MS) return;
    const column = slot.closest('.ag-col');
    const minutes = event.detail > 0 ? minutesAt(column, event.clientY) : null;
    onPick(column.dataset.date, slotRange(minutes ?? Number(slot.dataset.hour) * 60));
  });
}

/**
 * Settimana (7 days) or Giorno (1 day): headers, all-day band and the 24 hours in their own scroll area.
 * dayHref(day) is the address of a day in Giorno (null in Giorno itself); moreHref(day) that of the list from a day, for
 * the all-day events that do not fit in the band; onPick, when given, makes the hours buttons, and onIdle is called when
 * a drag on them is over.
 */
export function timeGrid({ days, events, today, now, dayHref = null, moreHref = null, onPick = null, onIdle = null }) {
  const writable = typeof onPick === 'function';
  const body = h(
    'div',
    { class: 'ag-row ag-body' },
    h(
      'div',
      { class: 'ag-gutter ag-hours', 'aria-hidden': 'true' },
      HOURS_OF_DAY.map((hour) => h('span', { class: 'ag-hour', style: { '--h': hour }, dataset: { hour: String(hour) } }, clockParam(hour * 60))),
    ),
    days.map((day) => dayColumn(day, { events, today, now, writable })),
  );
  if (writable) {
    slotKeys(body);
    pickOnGrid(body, onPick, onIdle);
  }
  return h(
    'div',
    { class: ['ag-cal', days.length === 1 ? 'ag-cal-day' : 'ag-cal-week'], style: { '--days': days.length } },
    h(
      'div',
      { class: 'ag-scroll' },
      h(
        'div',
        { class: 'ag-grid' },
        h('div', { class: 'ag-top' }, h('div', { class: 'ag-row ag-heads' }, h('div', { class: 'ag-gutter' }), days.map((day) => columnHead(day, today, dayHref))), band(events, days, moreHref)),
        body,
      ),
    ),
  );
}

/** Scrolls the grid to its first hour, as it opens. */
export function scrollToFirstHour(scroller) {
  const hour = Number.parseFloat(getComputedStyle(scroller).getPropertyValue('--ag-hour')) || HOUR_PX;
  scroller.scrollTop = FIRST_HOUR * hour;
}

/**
 * Keeps what gets the focus in the grid from ending up under the sticky headers and all-day band: the scroll box
 * leaves their height free (--ag-top-h, its scroll-padding-top), measured once the grid is on the page and again each
 * time the focus enters it, as the headers may have changed height since (a narrower window, a larger text).
 */
export function scrollUnderHeads(scroller) {
  const top = scroller.querySelector('.ag-top');
  if (!top) return;
  const fit = () => scroller.style.setProperty('--ag-top-h', `${top.offsetHeight}px`);
  fit();
  scroller.addEventListener('focusin', fit);
}

// --- Mese ------------------------------------------------------------------------------------------------------------

function monthCell({ date, inMonth, isToday }, events, dayHref) {
  const { shown, more } = dayChips(events, date);
  return h(
    'td',
    { class: [!inMonth && 'is-out', isToday && 'is-today'], 'aria-current': isToday ? 'date' : undefined, dataset: { date } },
    h(
      'div',
      { class: 'ag-cell' },
      h('a', { class: 'ag-daynum', href: dayHref(date), 'aria-label': dayLabel(date), dataset: { replace: '', focus: `day-${date}` } }, dayNumber(date)),
      shown.length
        ? h(
            'ul',
            { class: 'ag-chips' },
            shown.map((event) =>
              h(
                'li',
                null,
                eventButton(
                  event,
                  { date, className: 'ag-chip' },
                  // The icon outside the time, which a phone hides together with the space after it.
                  teamMark(event),
                  isAllDay(event.data) ? null : h('span', { class: 'ag-ev-time' }, eventClock(event.data.start), ' '),
                  h('span', { class: 'ag-ev-title' }, event.title),
                ),
              ),
            ),
          )
        : null,
      more
        ? h(
            'a',
            { class: 'ag-more', href: dayHref(date), 'aria-label': c.moreLabel(more, weekdayName(date), shortDate(date)), dataset: { replace: '', focus: `more-${date}` } },
            c.more(more),
          )
        : null,
    ),
  );
}

/** Mese: six weeks from the Monday on or before the 1st; a day's number and its «+N» open that day in Giorno. */
export function monthGrid({ anchor, events, today, dayHref }) {
  const cells = monthCells(anchor, today);
  const weeks = Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7));
  return h(
    'div',
    { class: 'ag-cal ag-cal-month' },
    h(
      'table',
      { class: 'ag-month' },
      h('thead', null, h('tr', null, DAY_KEYS.map((key) => h('th', { scope: 'col', abbr: dayName(key) }, dayShort(key))))),
      h('tbody', null, weeks.map((week) => h('tr', null, week.map((cell) => monthCell(cell, events, dayHref))))),
    ),
  );
}

// --- The window of an event ------------------------------------------------------------------------------------------

/**
 * The window of an event: its title, when, who and where (a web address is a link), with Apri and, for who can write,
 * Modifica. Esc closes it, also where the browser has no native dialog. onClose runs when it closes, however.
 */
export function eventDialog(event, { writable, onClose }) {
  const data = sanitizeEvent(event.data);
  const labels = Object.fromEntries(KINDS.event.fields.map((f) => [f.key, f.label]));
  const row = (label, value) => [h('dt', null, label), h('dd', null, value)];
  const body = h(
    'div',
    { class: 'ag-dialog' },
    h(
      'dl',
      { class: 'ag-dialog-fields' },
      row(tx.editor.event.when, eventWhen(data)),
      row(labels.participants, h('ul', { class: 'ag-people' }, data.participants.map((id) => h('li', null, memberChip(id))))),
      data.place ? row(labels.place, placeView(data.place, { class: 'ag-place-value' })) : null,
    ),
    h(
      'div',
      { class: 'ag-dialog-actions' },
      button(tx.common.actions.open, { kind: 'primary', href: `#/elemento/${event.id}` }), // i18n-ignore: address
      writable && !event.deleted_at ? button(tx.common.actions.edit, { iconName: 'edit', href: `#/modifica/${event.id}` }) : null, // i18n-ignore: address
    ),
  );
  const modal = openModal({ title: event.title, body, onClose });
  modal.dialog.classList.add('ag-dialog-window');
  modal.dialog.addEventListener('keydown', (key) => {
    if (key.key !== 'Escape') return;
    key.preventDefault();
    modal.close();
  });
  return modal;
}
