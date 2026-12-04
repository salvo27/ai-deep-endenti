import { HOURS, addDays, shortDate } from './availability.js';
import { DAY_MINUTES, clockText } from './timesheet.js';
import { clone, fmtDate } from './lib/format.js';
import { isPlainObject as isObject } from './lib/diff.js';
import { cleanLine, cleanText, intInRange, isIsoDate, uniqueUuids } from './lib/validate.js';
import { locale, tx } from './i18n/index.js';

// Shared agenda: events (kind 'event') that the whole project sees, advisors included, and keeps in the history.
// A day is an ISO key (YYYY-MM-DD) and a time is minutes from midnight, Italian wall-clock time, in 15-minute steps.
// An event has both start and end, or neither (all day); only an all-day event can last more days (end_date).
// The database checks the same rules (invalid_event): what passes here is what it accepts.

export const EVENT_STEP = 15; // minutes
export const MAX_PARTICIPANTS = 30;
export const MAX_SPAN_DAYS = 13;
export const PLACE_MAX = 200;
export const DETAILS_MAX = 2000;
export const UPCOMING_DAYS = 28;

// The keys that say when an event is: they move together (packWhen) and a change to them moves the event.
export const WHEN_KEYS = ['date', 'start', 'end', 'end_date'];

/** A time of an event in minutes (0..1440, a multiple of 15), or null. Accepts the text of a number, as forms give it. */
export function eventTime(value) {
  const minutes = intInRange(value, 0, DAY_MINUTES);
  return minutes !== null && minutes % EVENT_STEP === 0 ? minutes : null;
}

// The last day of an all-day event, when it is a real day after the first and at most MAX_SPAN_DAYS later.
const lastDay = (date, endDate) => (isIsoDate(date) && isIsoDate(endDate) && endDate > date && endDate <= addDays(date, MAX_SPAN_DAYS) ? endDate : null);

export function sanitizeEvent(raw) {
  const source = isObject(raw) ? raw : {};
  const data = {};
  if (isIsoDate(source.date)) data.date = source.date;
  const start = eventTime(source.start);
  const end = eventTime(source.end);
  if (start !== null && end !== null && start < end) Object.assign(data, { start, end });
  else if (data.date && lastDay(data.date, source.end_date)) data.end_date = source.end_date;
  data.participants = uniqueUuids(source.participants, MAX_PARTICIPANTS);
  const place = cleanLine(source.place, PLACE_MAX);
  const details = cleanText(source.details, DETAILS_MAX);
  if (place) data.place = place;
  if (details) data.details = details;
  return data;
}

export function eventProblem(data) {
  const problems = tx.boards.problems;
  if (!isIsoDate(data?.date)) return problems.missingEventDate;
  const count = Array.isArray(data.participants) ? data.participants.length : 0;
  if (!count) return problems.missingParticipants;
  if (count > MAX_PARTICIPANTS) return problems.tooManyParticipants(MAX_PARTICIPANTS);
  return null;
}

export const isAllDay = (data) => !Number.isInteger(data?.start);

export const isTeamEvent = (data) => (data?.participants?.length ?? 0) >= 2;

/** The days an event covers: its day, or every day from the first to the last one of an all-day event. */
export function eventDays(data) {
  if (!isIsoDate(data?.date)) return [];
  const last = (isAllDay(data) && lastDay(data.date, data.end_date)) || data.date;
  const days = [];
  for (let day = data.date; day <= last; day = addDays(day, 1)) days.push(day);
  return days;
}

/** The hours of the availability grid an event takes on each day it covers: every hour it touches, all of them if all day. */
export function eventHours(data) {
  if (isAllDay(data)) return [...HOURS];
  const first = Math.floor(data.start / 60);
  const last = Math.ceil(data.end / 60) - 1;
  return HOURS.filter((hour) => hour >= first && hour <= last);
}

const collator = new Intl.Collator(locale);
const startOf = (event) => (isAllDay(event?.data) ? -1 : event.data.start);

/** The order of the events of a day: all-day ones first, then by start, then by title as in a dictionary. */
export function compareEvents(a, b) {
  return startOf(a) - startOf(b) || collator.compare(a?.title ?? '', b?.title ?? '') || String(a?.id ?? '').localeCompare(String(b?.id ?? ''));
}

const liveEvents = (events) => (Array.isArray(events) ? events : []).filter((event) => isObject(event) && !event.deleted_at).sort(compareEvents);

/**
 * Who is in an event at each hour of the week that starts on `monday`, for the availability grid:
 * Map<userId, Array(7) of Map<hour, [{ id, title }]>>. Only people with at least one event hour in the week are there.
 */
export function eventBusy(events, monday) {
  const busy = new Map();
  if (!isIsoDate(monday)) return busy;
  const week = new Map(Array.from({ length: 7 }, (_, i) => [addDays(monday, i), i]));
  for (const event of liveEvents(events)) {
    const hours = eventHours(event.data);
    const people = [...new Set(Array.isArray(event.data?.participants) ? event.data.participants : [])];
    if (!hours.length || !people.length) continue;
    for (const day of eventDays(event.data)) {
      const index = week.get(day);
      if (index === undefined) continue;
      for (const person of people) {
        if (!busy.has(person)) busy.set(person, Array.from({ length: 7 }, () => new Map()));
        const byHour = busy.get(person)[index];
        for (const hour of hours) {
          if (!byHour.has(hour)) byHour.set(hour, []);
          byHour.get(hour).push({ id: event.id, title: event.title });
        }
      }
    }
  }
  return busy;
}

/**
 * The events of the `days` days from `from` (the local today, as an ISO key), grouped by day: only the days that have
 * some, in order, each with its events in the order of compareEvents. An event of more days is on each of them.
 */
export function upcoming(events, from, days = UPCOMING_DAYS) {
  if (!isIsoDate(from) || !(days > 0)) return [];
  const last = addDays(from, days - 1);
  const byDay = new Map();
  for (const event of liveEvents(events)) {
    for (const day of eventDays(event.data)) {
      if (day < from || day > last) continue;
      if (!byDay.has(day)) byDay.set(day, []);
      byDay.get(day).push(event);
    }
  }
  return [...byDay.keys()].sort().map((date) => ({ date, events: byDay.get(date) }));
}

/** A time of an event as a clock: 1080 is "18:00", and the end of the day is "24:00", not "00:00". */
export const eventClock = (minutes) => (minutes === DAY_MINUTES ? '24:00' : clockText(minutes));

const timeSpan = (data) => tx.agenda.when.span(eventClock(data.start), eventClock(data.end));

/** When an event is, in the agenda: "18:00-19:00", "All day", or the first and last day of an event of more days. */
export function whenText(data) {
  const w = tx.agenda.when;
  if (!isAllDay(data)) return timeSpan(data);
  const days = eventDays(data);
  if (days.length < 2) return w.allDay;
  const last = days[days.length - 1];
  return w.days(days[0], shortDate(days[0]), last, shortDate(last));
}

// Day, times and last day merge as one block: two people changing them at once is one conflict, "When".
export function packWhen(snapshot) {
  const copy = clone(snapshot);
  const data = copy?.data;
  if (!isObject(data) || WHEN_KEYS.every((key) => data[key] === undefined || data[key] === null)) return copy;
  data.when = WHEN_KEYS.map((key) => data[key] ?? '').join('|');
  for (const key of WHEN_KEYS) delete data[key];
  return copy;
}

export function unpackWhen(snapshot) {
  const copy = clone(snapshot);
  if (!isObject(copy?.data) || !('when' in copy.data)) return copy;
  const { when, ...rest } = copy.data;
  const [date, start, end, endDate] = typeof when === 'string' ? when.split('|') : [];
  const number = (text) => (/^\d+$/.test(text ?? '') ? Number(text) : undefined);
  const parts = { date: date || undefined, start: number(start), end: number(end), end_date: endDate || undefined };
  copy.data = { ...Object.fromEntries(Object.entries(parts).filter(([, value]) => value !== undefined)), ...rest };
  return copy;
}

/** A packed "when" (see packWhen) in the history and in a conflict: "10 dic 2026, 18:00-19:00". */
export function whenValue(packed) {
  const h = tx.agenda.history;
  const data = unpackWhen({ data: { when: packed } }).data;
  const span = isAllDay(data) || !Number.isInteger(data.end) ? null : timeSpan(data);
  if (!isIsoDate(data.date)) return span || String(packed);
  const date = fmtDate(data.date);
  if (span) return h.timed(date, span);
  const days = eventDays(data);
  if (days.length < 2) return h.allDay(date);
  const last = days[days.length - 1];
  return h.days(days[0], date, last, fmtDate(last));
}
