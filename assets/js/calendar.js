import { UPCOMING_DAYS, compareEvents, eventDays, eventTime, isAllDay, upcoming } from './agenda.js';
import { addDays, mondayOf } from './availability.js';
import { isPlainObject as isObject } from './lib/diff.js';
import { isIsoDate } from './lib/validate.js';
import { contrastRatio as wcagRatio, contrastText } from './public/survey-colors.js';
import { DAY_MINUTES } from './timesheet.js';

// The calendar of the agenda without DOM: the views and periods of the address, the month grid, the side-by-side lanes
// of the timed events, the band of the all-day ones, the slots picked on the grid and readable text on a profile colour.
// A day is an ISO key (YYYY-MM-DD) and day arithmetic is the UTC-based addDays, so a week with a daylight saving switch
// has 7 distinct days and every day has 24 hours of grid like any other. A time is minutes from midnight, Italian
// wall-clock time, as the events store it.

export const CALENDAR_VIEWS = Object.freeze(['settimana', 'mese', 'giorno', 'elenco']); // i18n-ignore: addresses
const [WEEK, MONTH, DAY, LIST] = CALENDAR_VIEWS;
export const SNAP = 15; // minutes
export const NEW_EVENT_MINUTES = 60;
export const MONTH_CHIPS = 3;
// The all-day band of Settimana and Giorno shows at most this many rows: with more, the last one says «+N» per day.
export const BAND_ROWS = 3;
// "Now" and "today" are those of Italy, whatever the zone of the device, like the times of the events.
export const HOME_ZONE = 'Europe/Rome';
// The colour of a person without one, as the avatars show it.
export const FALLBACK_COLOR = '#8a8f98';
// The width under which the page counts as a phone, as in the style sheet: there the list opens first.
export const PHONE_MEDIA = '(max-width: 720px)';
/** Whether the screen is a phone's, for the view the agenda opens with. Without matchMedia, a computer. */
export const isPhoneScreen = (win = globalThis.window) => Boolean(win?.matchMedia?.(PHONE_MEDIA)?.matches);

const WEEK_DAYS = 7;
const GRID_DAYS = 6 * WEEK_DAYS;

const homeClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: HOME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** The day (ISO key) and the minutes from midnight in Italy at `now`, a Date or milliseconds; anything else means now. */
export function romeNow(now = new Date()) {
  const time = typeof now === 'number' ? now : now?.getTime?.();
  const parts = Object.fromEntries(
    homeClock.formatToParts(Number.isFinite(time) ? time : Date.now()).map(({ type, value }) => [type, value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: (Number(parts.hour) % 24) * 60 + Number(parts.minute) };
}

/** The view of the address: one of CALENDAR_VIEWS, else the week on a computer and the list on a phone. */
export const parseView = (value, { phone = false } = {}) => (CALENDAR_VIEWS.includes(value) ? value : phone ? LIST : WEEK);

/** The day shown, from the address: a real ISO day, else today in Italy at `now`. */
export const parseDate = (value, now = new Date()) => (isIsoDate(value) ? value : romeNow(now).date);

const firstOfMonth = (day) => `${day.slice(0, 7)}-01`;

// The first day and the number of days of a view around `day`.
function span(view, day) {
  if (view === MONTH) return [mondayOf(firstOfMonth(day)), GRID_DAYS];
  if (view === DAY) return [day, 1];
  if (view === LIST) return [day, UPCOMING_DAYS];
  return [mondayOf(day), WEEK_DAYS];
}

/**
 * The days a view shows around `anchor` (an invalid one is today in Italy; an unknown view is the week):
 * week Monday to Sunday, day the anchor alone, month the 42 days of its grid, list UPCOMING_DAYS days from the anchor.
 */
export function periodOf(view, anchor) {
  const [from, length] = span(view, parseDate(anchor));
  const days = Array.from({ length }, (_, i) => addDays(from, i));
  return { from, to: days[length - 1], days };
}

/**
 * The anchor `step` periods later (or earlier, if negative): week ±7 days, day ±1, list ±UPCOMING_DAYS, month the first
 * of the month. A step that is not a whole number other than zero leaves the anchor as it is.
 */
export function shiftAnchor(view, anchor, step) {
  const day = parseDate(anchor);
  if (!Number.isInteger(step) || step === 0) return day;
  if (view === MONTH) {
    const date = new Date(`${firstOfMonth(day)}T00:00:00Z`);
    date.setUTCMonth(date.getUTCMonth() + step);
    return date.toISOString().slice(0, 10);
  }
  const size = view === DAY ? 1 : view === LIST ? UPCOMING_DAYS : WEEK_DAYS;
  return addDays(day, size * step);
}

/** The 42 days of the month grid of `anchor`, from the Monday on or before the 1st: those of other months are not inMonth. */
export function monthCells(anchor, today) {
  const day = parseDate(anchor);
  const month = day.slice(0, 7);
  return periodOf(MONTH, day).days.map((date) => ({ date, inMonth: date.startsWith(month), isToday: date === today }));
}

const liveEvents = (events) => (Array.isArray(events) ? events : []).filter((event) => isObject(event) && !event.deleted_at);

// The minutes of a timed event when they make a span within its day (what sanitizeEvent keeps), else null.
function timeSpan(data) {
  if (isAllDay(data)) return null;
  const start = eventTime(data.start);
  const end = eventTime(data.end);
  return start !== null && end !== null && start < end ? { start, end } : null;
}

// Earlier first; at the same start the longer one, on the left; then the order of the agenda (title, id).
const byStart = (a, b) => a.start - b.start || b.end - a.end || compareEvents(a.event, b.event);

/**
 * The timed events of `day` as blocks of the day column: [{ event, start, end, lane, lanes }] in a fixed order.
 * Events that overlap, directly or through others, form a cluster: each takes the leftmost lane free at its start, and
 * all of them split the column in as many lanes as the cluster needs. One that starts when another ends does not overlap.
 */
export function timedLayout(events, day) {
  if (!isIsoDate(day)) return [];
  const blocks = [];
  for (const event of liveEvents(events)) {
    const times = event.data?.date === day ? timeSpan(event.data) : null;
    if (times) blocks.push({ event, start: times.start, end: times.end, lane: 0, lanes: 1 });
  }
  blocks.sort(byStart);
  let cluster = [];
  let laneEnds = [];
  let clusterEnd = 0;
  const close = () => cluster.forEach((block) => Object.assign(block, { lanes: laneEnds.length }));
  for (const block of blocks) {
    if (cluster.length && block.start >= clusterEnd) {
      close();
      cluster = [];
      laneEnds = [];
    }
    const free = laneEnds.findIndex((end) => end <= block.start);
    block.lane = free < 0 ? laneEnds.length : free;
    laneEnds[block.lane] = block.end;
    clusterEnd = cluster.length ? Math.max(clusterEnd, block.end) : block.end;
    cluster.push(block);
  }
  close();
  return blocks;
}

/**
 * The all-day events (of one or more days) that cover some of `days`, consecutive ISO days, as bars of the band on top:
 * [{ event, first, span, row, before, after }]. first is the column of the first day shown, span the columns, row the
 * line of the band (each bar on the topmost one where it overlaps no other), before and after say that the event goes
 * on outside the days shown.
 */
export function allDayBand(events, days) {
  if (!Array.isArray(days) || !days.length || !days.every(isIsoDate)) return [];
  const column = new Map(days.map((day, i) => [day, i]));
  const bars = [];
  for (const event of liveEvents(events)) {
    if (!isAllDay(event.data)) continue;
    const covered = eventDays(event.data);
    const shown = covered.filter((day) => column.has(day));
    if (!shown.length) continue;
    bars.push({
      event,
      first: column.get(shown[0]),
      span: shown.length,
      row: 0,
      before: covered[0] < days[0],
      after: covered[covered.length - 1] > days[days.length - 1],
    });
  }
  bars.sort((a, b) => a.first - b.first || b.span - a.span || compareEvents(a.event, b.event));
  const rowEnds = [];
  for (const bar of bars) {
    const free = rowEnds.findIndex((last) => last < bar.first);
    bar.row = free < 0 ? rowEnds.length : free;
    rowEnds[bar.row] = bar.first + bar.span - 1;
  }
  return bars;
}

/**
 * The bars of the all-day band that fit in `rows` rows, from allDayBand. With more rows the band would push the hours out
 * of their box: the first rows - 1 are shown and the last one counts, for each of the `dayCount` columns, the bars left
 * out that cover it. rows is the number of rows the band takes.
 */
export function bandFit(bars, dayCount, rows = BAND_ROWS) {
  const more = Array.from({ length: dayCount }, () => 0);
  const needed = bars.length ? Math.max(...bars.map((bar) => bar.row)) + 1 : 0;
  if (needed <= rows) return { bars, more, rows: needed };
  const kept = rows - 1;
  for (const bar of bars) {
    if (bar.row < kept) continue;
    for (let column = bar.first; column < bar.first + bar.span; column += 1) more[column] += 1;
  }
  return { bars: bars.filter((bar) => bar.row < kept), more, rows };
}

/** The events of a day of the month grid in the order of the agenda: the first `max` shown, how many more. */
export function dayChips(events, day, max = MONTH_CHIPS) {
  const list = upcoming(events, day, 1)[0]?.events ?? [];
  const count = Math.max(0, Math.min(Number.isInteger(max) ? max : MONTH_CHIPS, list.length));
  return { shown: list.slice(0, count), more: list.length - count };
}

/** Minutes down to the quarter of an hour, within the day (0..1440). */
export function snapMinutes(minutes) {
  const value = Math.floor(minutes / SNAP) * SNAP;
  return Number.isNaN(value) ? 0 : Math.min(Math.max(value, 0), DAY_MINUTES);
}

// The quarter of an hour a point of the grid falls in: its bottom edge, 24:00, belongs to the last one.
const slotOf = (minutes) => Math.min(snapMinutes(minutes), DAY_MINUTES - SNAP);

/**
 * The times of a new event picked on the grid, from minutes of the day where the pointer was. A click (no end) starts
 * in the quarter clicked and lasts NEW_EVENT_MINUTES, up to 24:00; a drag, in either direction, takes every quarter
 * from the one where it started to the one where it ended, both included, so at least SNAP minutes.
 */
export function slotRange(startMinutes, endMinutes) {
  if (endMinutes === undefined || endMinutes === null) {
    const start = slotOf(startMinutes);
    return { start, end: Math.min(start + NEW_EVENT_MINUTES, DAY_MINUTES) };
  }
  const [a, b] = [slotOf(startMinutes), slotOf(endMinutes)];
  return { start: Math.min(a, b), end: Math.max(a, b) + SNAP };
}

/** A time for the dalle/alle parameters of a new event: 555 is "9:15", the end of the day "24:00". */
export function clockParam(minutes) {
  const value = snapMinutes(minutes);
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
}

/** A colour as "#rrggbb" in lower case, from "#rrggbb" or "#rgb" in either case; anything else is null. */
export function hexColor(value) {
  if (typeof value !== 'string') return null;
  if (/^#[0-9a-f]{6}$/i.test(value)) return value.toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(value)) return `#${[...value.slice(1)].map((c) => c + c).join('')}`.toLowerCase();
  return null;
}

/** The WCAG 2 contrast ratio of two colours (1 to 21), or null if either is not a hex colour. */
export function contrastRatio(hexA, hexB) {
  const [a, b] = [hexColor(hexA), hexColor(hexB)];
  return a && b ? wcagRatio(a, b) : null;
}

/** The text colour for a background: black or white, whichever contrasts more; a colour that is not valid is the fallback. */
export const readableTextOn = (hex) => contrastText(hexColor(hex) ?? FALLBACK_COLOR);
