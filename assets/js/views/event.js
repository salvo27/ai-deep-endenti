import { h } from '../lib/dom.js';
import { tx } from '../i18n/index.js';
import { fmtDate } from '../lib/format.js';
import { isIsoDate, uniqueUuids } from '../lib/validate.js';
import { addDays, weekdayName as weekday } from '../availability.js';
import { MAX_PARTICIPANTS, MAX_SPAN_DAYS, eventDays, eventTime, isAllDay, sanitizeEvent, whenText } from '../agenda.js';
import { isPhoneScreen, parseView, periodOf, romeNow } from '../calendar.js';
import { KINDS } from '../schema.js';
import { state } from '../store.js';
import { keyBack, parseHash, returnTo } from '../router.js';
import { chosenMemberIds } from './who-counts.js';
import { memberChip, placeView, textBlock } from './components.js';

// An event of the shared agenda in the editor and on its own page (#/elemento/<id>).

// The agenda, where a new event goes back to and where the page of an event leads. An address, the same in every language.
export const AGENDA_ROUTE = '/squadra/agenda'; // i18n-ignore: address
// The parameters of the link that opens a new event already filled in ("Fix it here" of the availability page): the day,
// the first and the last hour, and who must be there as chosen on this device. Never ids of people in the address.
const PARAMS = { date: 'data', from: 'dalle', to: 'alle', who: 'chi', available: 'disponibilita' }; // i18n-ignore: address parameters

// The parameters of the agenda's own address that say what it shows: the view and the day it is anchored on.
const AGENDA_PARAMS = { view: 'modo', date: 'data' }; // i18n-ignore: address parameters

const pathOf = (key) => (typeof key === 'string' ? parseHash(`#${key}`).path : null);
const isEventPage = (key, id) => {
  const path = pathOf(key);
  return Boolean(id) && (path === `/elemento/${id}` || Boolean(path?.startsWith(`/elemento/${id}/`)));
};

/**
 * The agenda to show after saving an event, from the agenda address it was opened from (or the bare agenda): the same
 * view and filter, on the same period when that already shows the event, otherwise on the event's day. An address
 * without a day shows today's period and follows today: it stays so when that period shows the event.
 */
export function agendaAfterSave(key, data, { phone = isPhoneScreen(), now = new Date() } = {}) {
  const query = pathOf(key) === AGENDA_ROUTE ? parseHash(`#${key}`).query : new URLSearchParams();
  const shown = query.get(AGENDA_PARAMS.date);
  if (isIsoDate(data?.date)) {
    const anchor = isIsoDate(shown) ? shown : romeNow(now).date;
    const { from, to } = periodOf(parseView(query.get(AGENDA_PARAMS.view), { phone }), anchor);
    const visible = eventDays(data).some((day) => day >= from && day <= to);
    if (!visible) query.set(AGENDA_PARAMS.date, data.date);
  }
  const search = query.toString();
  return search ? `${AGENDA_ROUTE}?${search}` : AGENDA_ROUTE;
}

/**
 * After an event is saved: back to the agenda it was opened from, through the history, so that neither the form nor
 * the event's own page (when the form was opened from it) stay behind «Indietro»; shown on the event's period. When
 * the form was not opened from the agenda (a link, the availability page), the agenda takes the form's place.
 */
export function backToAgenda(event, options) {
  let steps = 1;
  if (isEventPage(keyBack(steps), event?.id)) steps += 1;
  const from = keyBack(steps);
  const fromAgenda = pathOf(from) === AGENDA_ROUTE;
  return returnTo(fromAgenda ? steps : 0, agendaAfterSave(fromAgenda ? from : AGENDA_ROUTE, event?.data, options));
}

// A time of the address in minutes: a whole hour ("9", "24", as "Fix it here" writes it) or hours and minutes in
// 15-minute steps ("9:15", "09:15", "24:00", as the agenda calendar writes them). Anything else is null.
function timeOf(value) {
  const match = /^(\d{1,2})(?::(\d{2}))?$/.exec(value ?? '');
  if (!match) return null;
  const minutes = Number(match[2] ?? 0);
  return minutes < 60 ? eventTime(Number(match[1]) * 60 + minutes) : null;
}

/**
 * The data of a new event from the address: the day (today in Italy if missing or wrong, the "today" of the agenda,
 * whatever the zone of the device), the times if valid, the participants.
 */
export function eventPrefill(query = new URLSearchParams()) {
  const date = isIsoDate(query.get(PARAMS.date)) ? query.get(PARAMS.date) : romeNow().date;
  const participants = query.get(PARAMS.who) === PARAMS.available ? chosenMemberIds() : [state.user?.id].filter(Boolean);
  const data = { date, participants };
  const start = timeOf(query.get(PARAMS.from));
  const end = timeOf(query.get(PARAMS.to));
  if (start !== null && end !== null && start < end) Object.assign(data, { start, end });
  return data;
}

/**
 * What the editor must refuse before saving, on the data as the form holds it: sanitizeEvent would quietly drop a lone
 * time, an end before the start or a wrong last day, and the event would be saved as something else.
 */
export function eventFormProblem(raw) {
  const p = tx.editor.event.problems;
  const start = eventTime(raw?.start);
  const end = eventTime(raw?.end);
  if ((start === null) !== (end === null)) return p.halfTime;
  if (start !== null && start >= end) return p.endBeforeStart;
  if (isIsoDate(raw?.end_date)) {
    if (start !== null) return p.lastDayWithTimes;
    if (isIsoDate(raw.date) && raw.end_date <= raw.date) return p.lastDayBefore;
    if (isIsoDate(raw.date) && raw.end_date > addDays(raw.date, MAX_SPAN_DAYS)) return p.tooLong(MAX_SPAN_DAYS);
  }
  if (uniqueUuids(raw?.participants, Infinity).length > MAX_PARTICIPANTS) return tx.boards.problems.tooManyParticipants(MAX_PARTICIPANTS);
  return null;
}

/** When an event is, in full: "Thursday 10 Dec 2026, 18:00-19:00", "... all day", or its first and last day. */
export function eventWhen(data) {
  const t = tx.editor.event;
  if (!isIsoDate(data?.date)) return '';
  if (!isAllDay(data)) return t.timed(weekday(data.date), fmtDate(data.date), whenText(data));
  const days = eventDays(data);
  const last = days[days.length - 1];
  if (days.length < 2) return t.allDay(weekday(data.date), fmtDate(data.date));
  return t.days(weekday(data.date), fmtDate(data.date), weekday(last), fmtDate(last));
}

const row = (label, value, wide = false) =>
  h('div', { class: ['field-view', wide && 'is-wide'] }, h('dt', null, label), h('dd', null, value));

/** The details of an event on its page: when, who, where and the details, as plain text. */
export function eventView(item) {
  const data = sanitizeEvent(item.data);
  const fields = Object.fromEntries(KINDS.event.fields.map((f) => [f.key, f.label]));
  return h(
    'dl',
    { class: 'fields-grid event-view' },
    row(tx.editor.event.when, eventWhen(data), true),
    row(fields.participants, h('div', { class: 'chips' }, data.participants.map((id) => memberChip(id))), true),
    data.place ? row(fields.place, placeView(data.place, { class: 'event-place' }), true) : null,
    data.details ? row(fields.details, textBlock(data.details), true) : null,
  );
}
