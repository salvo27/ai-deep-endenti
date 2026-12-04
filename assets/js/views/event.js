import { h } from '../lib/dom.js';
import { tx } from '../i18n/index.js';
import { dayKey, fmtDate } from '../lib/format.js';
import { isIsoDate, uniqueUuids } from '../lib/validate.js';
import { addDays, weekdayName as weekday } from '../availability.js';
import { MAX_PARTICIPANTS, MAX_SPAN_DAYS, eventDays, eventTime, isAllDay, sanitizeEvent, whenText } from '../agenda.js';
import { KINDS } from '../schema.js';
import { state } from '../store.js';
import { chosenMemberIds } from './who-counts.js';
import { memberChip, placeView, textBlock } from './components.js';

// An event of the shared agenda in the editor and on its own page (#/elemento/<id>).

// The agenda, where a new event goes back to and where the page of an event leads. An address, the same in every language.
export const AGENDA_ROUTE = '/squadra/agenda'; // i18n-ignore: address
// The parameters of the link that opens a new event already filled in ("Fix it here" of the availability page): the day,
// the first and the last hour, and who must be there as chosen on this device. Never ids of people in the address.
const PARAMS = { date: 'data', from: 'dalle', to: 'alle', who: 'chi', available: 'disponibilita' }; // i18n-ignore: address parameters

const hourOf = (value) => (/^\d{1,2}$/.test(value ?? '') ? Number(value) : null);

/** The data of a new event from the address: the day (today if missing or wrong), the hours if valid, the participants. */
export function eventPrefill(query = new URLSearchParams()) {
  const date = isIsoDate(query.get(PARAMS.date)) ? query.get(PARAMS.date) : dayKey(new Date());
  const participants = query.get(PARAMS.who) === PARAMS.available ? chosenMemberIds() : [state.user?.id].filter(Boolean);
  const data = { date, participants };
  const from = hourOf(query.get(PARAMS.from));
  const to = hourOf(query.get(PARAMS.to));
  if (from !== null && to !== null && from < to && to <= 24) Object.assign(data, { start: from * 60, end: to * 60 });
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
