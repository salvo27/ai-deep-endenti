import { h, openModal, toast } from '../lib/dom.js';
import { merge3, resolveConflicts, snapshotOf, diffWords } from '../lib/diff.js';
import { tx } from '../i18n/index.js';
import { describePath, fieldOf, formatValue } from '../schema.js';
import { photoView } from './components.js';
import { labelContext, memberName, saveSnapshot, state, statusError } from '../store.js';
import { packWhen, unpackWhen } from '../agenda.js';

const MAX_ATTEMPTS = 4;
const same = (snapshot) => snapshot;
// Day, times and last day of an event merge as one block, "When": two people moving it at once is one conflict, and a
// day from one with the times of the other never makes an event that nobody chose.
const PACKING = { event: [packWhen, unpackWhen] };

function renderValue(kind, path, value, base) {
  if (value === undefined || value === null || value === '') return h('span', { class: 'muted' }, tx.editor.merge.empty);
  if (fieldOf(kind, path.replace(/^data\./, '').split('.')[0])?.type === 'image') return photoView(value, { alt: tx.editor.components.photo, size: 64 });
  if (kind === 'idea' && path.startsWith('data.roadmap.')) return h('span', null, String(formatValue(kind, path, value, labelContext)));
  const shown = formatValue(kind, path, value, labelContext);
  // Only free text is compared word by word: a value stored as a code (a status, a choice) is shown in words.
  if (typeof value === 'string' && typeof base === 'string' && shown === value) {
    return h(
      'div',
      { class: 'text-block diff-inline' },
      diffWords(base, value).map((op) => (op.t === 'eq' ? op.v : h(op.t === 'add' ? 'ins' : 'del', null, op.v))), // i18n-ignore (HTML tags)
    );
  }
  if (Array.isArray(shown)) return h('span', null, shown.join(', '));
  if (typeof shown === 'object') return h('code', null, JSON.stringify(shown));
  return h('div', { class: 'text-block' }, String(shown));
}

export function conflictDialog({ kind, conflicts, theirsAuthor }) {
  const texts = tx.editor.merge;
  return new Promise((resolve) => {
    const choices = conflicts.map(() => 'mine');
    const rows = conflicts.map((conflict, index) => {
      const name = `conflict-${index}`;
      const option = (value, label, content) =>
        h(
          'label',
          { class: 'conflict-option' },
          h('input', { type: 'radio', name, value, checked: value === 'mine', onChange: () => (choices[index] = value) }),
          h('span', { class: 'conflict-option-label' }, label),
          content,
        );
      return h(
        'fieldset',
        { class: 'conflict' },
        h('legend', null, describePath(kind, conflict.path, labelContext)),
        option('mine', texts.yours, renderValue(kind, conflict.path, conflict.mine, conflict.base)),
        option('theirs', theirsAuthor ? texts.theirs(theirsAuthor) : texts.elsewhere, renderValue(kind, conflict.path, conflict.theirs, conflict.base)),
      );
    });
    openModal({
      title: texts.title,
      wide: true,
      body: h('div', null, h('p', null, theirsAuthor ? texts.introOther(theirsAuthor) : texts.introSelf), rows),
      onClose: (value) => resolve(value === true ? choices : null),
      actions: [
        { label: tx.common.actions.cancel, value: false },
        { label: texts.saveChoices, value: true, kind: 'primary' },
      ],
    });
  });
}

// Salva come un push: se nel frattempo qualcuno ha salvato, unisce le modifiche come un rebase e riprova.
export async function saveWithMerge(item, base, mine, message, { resolveConflict = conflictDialog } = {}) {
  let target = item;
  let baseSnapshot = base;
  let current = mine;
  const [pack, unpack] = PACKING[item.kind] || [same, same];
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const result = await saveSnapshot(target, current, message);
    if (result.status === 'ok') return { item: result.item, merged: attempt > 0 };
    if (result.status !== 'conflict' || !result.item) throw statusError(result.status);

    const theirs = result.item;
    const merged = merge3(pack(baseSnapshot), pack(result.snapshot), pack(snapshotOf(theirs)));
    let next = merged.value;
    if (merged.conflicts.length) {
      // Salvato da me su un altro dispositivo: niente nome, sembrerebbe un'altra persona.
      const theirsAuthor = theirs.updated_by === state.user?.id ? null : memberName(theirs.updated_by);
      const choices = await resolveConflict({ kind: item.kind, conflicts: merged.conflicts, theirsAuthor });
      if (!choices) return { cancelled: true, item: theirs };
      next = resolveConflicts(merged.value, merged.conflicts, choices);
    } else {
      toast(theirs.updated_by === state.user?.id ? tx.editor.merge.mergedSelf : tx.editor.merge.mergedOther(memberName(theirs.updated_by)));
    }
    target = theirs;
    baseSnapshot = snapshotOf(theirs);
    current = unpack(next);
  }
  throw statusError('conflict');
}
