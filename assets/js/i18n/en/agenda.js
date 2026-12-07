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
    intro: 'The project\'s events. Everyone sees them, advisors included, and they stay in the history even when cancelled.',
    privateLink: 'For private things, just mark the hour in your busy hours',
    zoneNote: 'Times are in Italian time.',
    newEvent: 'New event',
    views: { label: 'View', all: 'All', mine: 'Only mine' },
    modes: { label: 'Calendar layout', week: 'Week', month: 'Month', day: 'Day', list: 'List' },
    nav: {
      label: 'Period shown',
      previous: { week: 'Previous week', month: 'Previous month', day: 'Previous day', list: (days) => `Previous ${days} days` },
      next: { week: 'Next week', month: 'Next month', day: 'Next day', list: (days) => `Next ${days} days` },
    },
    period: {
      range: (from, to) => `${from} - ${to}`,
      month: (month, year) => `${month} ${year}`,
      day: (weekday, date) => `${weekday} ${date}`,
    },
    legend: { label: 'Key', team: 'Team event', single: 'One person\'s event: the colour of their profile' },
    calendar: {
      allDay: 'All day',
      slot: (weekday, date, start, end) => `New event ${weekday} ${date}, ${start}-${end}`,
      event: (title, when, who) => [title, when, who].filter(Boolean).join(', '),
      team: 'team event',
      more: (count) => `+${count} more`,
      moreLabel: (count, weekday, date) => `+${count} more ${count === 1 ? 'event' : 'events'} on ${weekday} ${date}`,
    },
    today: 'Today',
    tomorrow: 'Tomorrow',
    day: (weekday, date) => `${weekday} ${date}`,
    placeLabel: 'Place:',
    empty: (days) => `No events in the next ${days} days.`,
    emptyMine: (days) => `You have no events in the next ${days} days.`,
    emptyPeriod: 'No events in this period.',
    emptyPeriodMine: 'You have no events in this period.',
  },
};
