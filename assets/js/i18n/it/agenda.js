// Testi in italiano: è la lingua di riferimento, l'inglese ne segue la forma.
// Shared agenda: the events of the project, that everyone sees, advisors included.
import { withDay } from './availability.js';

const capital = (text) => String(text).charAt(0).toUpperCase() + String(text).slice(1);

export const agenda = {
  // When an event is: times and dates arrive already written ("18:00", "30 nov").
  when: {
    allDay: 'Tutto il giorno',
    span: (start, end) => `${start}-${end}`,
    // An all-day event over more days: «Dal 30 nov al 2 dic», «Dall'8 dic all'11 dic» (the article elides before 1, 8 and 11).
    days: (fromKey, from, toKey, to) => capital(`${withDay('dal', fromKey, from)} ${withDay('al', toKey, to)}`),
  },
  // History and conflicts: the day with its year and the times, as «10 dic 2026, 18:00-19:00».
  history: {
    timed: (date, span) => `${date}, ${span}`,
    allDay: (date) => `${date}, tutto il giorno`,
    days: (fromKey, from, toKey, to) => `${withDay('dal', fromKey, from)} ${withDay('al', toKey, to)}`,
  },
  // The Agenda tab of the Squadra page: the events of the next days, grouped by day.
  page: {
    intro: (days) => `Gli eventi del progetto nei prossimi ${days} giorni. Li vedono tutti, advisor compresi, e restano nello storico anche se annullati.`,
    privateLink: 'Per le cose private segna solo l\'ora nei tuoi impegni',
    zoneNote: 'Orari in ora italiana.',
    newEvent: 'Nuovo evento',
    views: { label: 'Vista', all: 'Tutti', mine: 'Solo i miei' },
    today: 'Oggi',
    tomorrow: 'Domani',
    // «Sabato 12 dic»: the weekday and the date arrive already written.
    day: (weekday, date) => capital(`${weekday} ${date}`),
    // Read by screen readers before the place, which the page shows without a label.
    placeLabel: 'Luogo:',
    empty: (days) => `Nessun evento nei prossimi ${days} giorni.`,
    emptyMine: (days) => `Non partecipi a nessun evento nei prossimi ${days} giorni.`,
  },
};
