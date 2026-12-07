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
  // The Agenda tab of the Squadra page: a calendar by week, month or day, or the list of the next days.
  page: {
    intro: 'Gli eventi del progetto. Li vedono tutti, advisor compresi, e restano nello storico anche se annullati.',
    privateLink: 'Per le cose private segna solo l\'ora nei tuoi impegni',
    zoneNote: 'Orari in ora italiana.',
    newEvent: 'Nuovo evento',
    views: { label: 'Vista', all: 'Tutti', mine: 'Solo i miei' },
    // The four ways of showing the calendar; the address keeps its own words (modo=settimana, mese, giorno, elenco).
    modes: { label: 'Formato del calendario', week: 'Settimana', month: 'Mese', day: 'Giorno', list: 'Elenco' },
    // The arrows around «Oggi»: they move by the period shown.
    nav: {
      label: 'Periodo mostrato',
      previous: { week: 'Settimana precedente', month: 'Mese precedente', day: 'Giorno precedente', list: (days) => `${days} giorni precedenti` },
      next: { week: 'Settimana successiva', month: 'Mese successivo', day: 'Giorno successivo', list: (days) => `${days} giorni successivi` },
    },
    // The period shown, with the dates already written: «30 nov - 6 dic 2026», «dicembre 2026», «venerdì 4 dicembre 2026».
    period: {
      range: (from, to) => `${from} - ${to}`,
      month: (month, year) => `${month} ${year}`,
      day: (weekday, date) => `${weekday} ${date}`,
    },
    legend: { label: 'Legenda', team: 'Evento del team', single: 'Evento di una persona: il colore del suo profilo' },
    // The grids of Settimana, Giorno and Mese. Weekday, date and times arrive already written.
    calendar: {
      allDay: 'Tutto il giorno',
      // An hour of the grid that opens a new event: «Nuovo evento giovedì 10 dic, 9:00-10:00».
      slot: (weekday, date, start, end) => `Nuovo evento ${weekday} ${date}, ${start}-${end}`,
      // What a screen reader hears of an event, as the colour says it to the eye: «Esame, 09:00-12:00, Bruno».
      event: (title, when, who) => [title, when, who].filter(Boolean).join(', '),
      team: 'evento del team',
      more: (count) => (count === 1 ? '+1 altro' : `+${count} altri`),
      // Starts with what the link shows, so who speaks to the page can say it: «+2 altri eventi giovedì 10 dic».
      moreLabel: (count, weekday, date) => `${count === 1 ? '+1 altro evento' : `+${count} altri eventi`} ${weekday} ${date}`,
    },
    today: 'Oggi',
    tomorrow: 'Domani',
    // «Sabato 12 dic»: the weekday and the date arrive already written.
    day: (weekday, date) => capital(`${weekday} ${date}`),
    // Read by screen readers before the place, which the page shows without a label.
    placeLabel: 'Luogo:',
    empty: (days) => `Nessun evento nei prossimi ${days} giorni.`,
    emptyMine: (days) => `Non partecipi a nessun evento nei prossimi ${days} giorni.`,
    // The list from a day other than today.
    emptyPeriod: 'Nessun evento in questi giorni.',
    emptyPeriodMine: 'Non partecipi a nessun evento in questi giorni.',
  },
};
