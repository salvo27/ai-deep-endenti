import { isUuid } from '../lib/validate.js';
import { readProjectLocal, state, writeProjectLocal } from '../store.js';

// "Who needs to be there" of the availability page: admins and members count by default, advisors only when chosen.
// The choice is remembered on this device, for each project. The agenda editor reuses it (chi=disponibilita), so the
// rule lives here only.

const CHOICE_KEY = 'disponibilita-chi'; // i18n-ignore: key saved on the device

/** The choice saved on this device: the people added (on) and removed (off) by hand. */
export function loadChoice() {
  const saved = readProjectLocal(CHOICE_KEY);
  const ids = (list) => (Array.isArray(list) ? list.filter(isUuid) : []);
  return { on: ids(saved?.on), off: ids(saved?.off) };
}

export const saveChoice = (choice) => writeProjectLocal(CHOICE_KEY, choice);

export const isChosen = (member, choice) =>
  choice.on.includes(member.user_id) || (member.role !== 'advisor' && !choice.off.includes(member.user_id));

/** The ids of the members who count, in the order of the members. */
export const chosenMemberIds = (members = state.members, choice = loadChoice()) =>
  members.filter((member) => isChosen(member, choice)).map((member) => member.user_id);
