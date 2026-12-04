// Same entries as ../it/agenda.js, which is the reference: tests/unit/i18n.test.mjs checks it.
// English has no article before a day, so the date keys the Italian needs for elision are simply not used here.
export const agenda = {
  when: {
    allDay: 'All day',
    span: (start, end) => `${start}-${end}`,
    days: (fromKey, from, toKey, to) => `From ${from} to ${to}`,
  },
  history: {
    timed: (date, span) => `${date}, ${span}`,
    allDay: (date) => `${date}, all day`,
    days: (fromKey, from, toKey, to) => `from ${from} to ${to}`,
  },
  page: {
    intro: (days) => `The project's events in the next ${days} days. Everyone sees them, advisors included, and they stay in the history even when cancelled.`,
    privateLink: 'For private things, just mark the hour in your busy hours',
    zoneNote: 'Times are in Italian time.',
    newEvent: 'New event',
    views: { label: 'View', all: 'All', mine: 'Only mine' },
    today: 'Today',
    tomorrow: 'Tomorrow',
    day: (weekday, date) => `${weekday} ${date}`,
    placeLabel: 'Place:',
    empty: (days) => `No events in the next ${days} days.`,
    emptyMine: (days) => `You have no events in the next ${days} days.`,
  },
};
