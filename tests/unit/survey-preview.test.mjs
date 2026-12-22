import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PREVIEW_HEIGHT, PREVIEW_WIDTH, drawPreview, layoutTitle, previewCrop, previewPath, wrapTitle } from '../../assets/js/survey-preview.js';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

// The same vectors as supabase/tests/database/09_anteprima_dei_link.test.sql: the site uploads the file the Worker looks for.
test('the path of the preview is the one the database computes', async () => {
  const id = 'aaaaaaaa-0000-4000-8000-000000000001';
  assert.equal(await previewPath(id, 'Turni in reparto: perché è così?', '#15803d'), `${id}/1d12535a-998c-8f8c-f417-d75e243fbd6a.jpg`);
  assert.equal(await previewPath(id, 'Turni in reparto: perché è così?', 'rosso'), `${id}/d1c8a59a-4f66-6e7b-f9d1-382d986180ce.jpg`);
  assert.equal(await previewPath(id, 'Turni in reparto: perché è così?', undefined), `${id}/d1c8a59a-4f66-6e7b-f9d1-382d986180ce.jpg`);
  assert.match(await previewPath(id, 'Altro', '#15803d'), new RegExp(`^${UUID}/${UUID}\\.jpg$`), 'the shape the storage accepts');
  assert.notEqual(await previewPath(id, 'Altro', '#15803d'), await previewPath(id, 'Altro ', '#15803d'), 'every change of title makes a new image');
});

// Every character is 10 pixels wide.
const measure = (text) => text.length * 10;

test('a title is split into lines by words, each within the width', () => {
  assert.deepEqual(wrapTitle(measure, 'Turni in reparto', 300, 3), ['Turni in reparto']);
  assert.deepEqual(wrapTitle(measure, 'Come organizzate oggi i turni', 190, 3), ['Come organizzate', 'oggi i turni']);
  assert.deepEqual(wrapTitle(measure, '  spazi   in   più  ', 300, 3), ['spazi in più']);
  for (const line of wrapTitle(measure, 'Una domanda molto lunga sul lavoro di tutti i giorni', 120, 3)) assert.ok(measure(line) <= 120, line);
});

test('what does not fit ends with an ellipsis, never beyond the width or the lines', () => {
  const lines = wrapTitle(measure, 'uno due tre quattro cinque sei sette otto nove', 100, 2);
  assert.equal(lines.length, 2);
  assert.match(lines[1], /…$/);
  for (const line of lines) assert.ok(measure(line) <= 100, line);
  const [word] = wrapTitle(measure, 'Supercalifragilistichespiralidoso', 100, 3);
  assert.ok(measure(word) <= 100 && word.endsWith('…'), word);
});

test('the title gets the biggest size at which it fits whole in three lines', () => {
  const at = (size) => (text) => text.length * size * 0.5;
  assert.equal(layoutTitle(at, 'Turni').size, 72);
  const long = layoutTitle(at, 'Come organizzate oggi i turni in reparto con i colleghi e come dividete le notti e i festivi');
  assert.ok(long.size < 72, String(long.size));
  assert.ok(long.lines.length <= 3 && !long.lines.at(-1).endsWith('…'), long.lines.join(' / '));
  const huge = layoutTitle(at, 'parola '.repeat(80));
  assert.equal(huge.lines.length, 3);
  assert.match(huge.lines[2], /…$/);
});

// A 2D context that keeps what was written and the colours used.
function fakeContext() {
  const calls = { text: [], fills: [] };
  const target = {
    calls,
    font: '',
    fillStyle: '',
    strokeStyle: '',
    measureText: (text) => ({ width: text.length * Number(/(\d+)px/.exec(target.font)?.[1] || 10) * 0.5 }),
    fillText: (text, x, y) => calls.text.push({ text, x, y, color: target.fillStyle }),
    fillRect: () => calls.fills.push(target.fillStyle),
  };
  return new Proxy(target, { get: (t, key) => (key in t ? t[key] : () => {}) });
}

test('the image has the colour of the survey and its title, in the colour that reads best on it', () => {
  const ctx = fakeContext();
  const canvas = { width: 0, height: 0, getContext: (kind) => (kind === '2d' ? ctx : null) };
  assert.equal(drawPreview(canvas, 'Turni in reparto', '#15803d'), true);
  assert.equal(canvas.width, PREVIEW_WIDTH);
  assert.equal(canvas.height, PREVIEW_HEIGHT);
  assert.deepEqual([PREVIEW_WIDTH, PREVIEW_HEIGHT], [1200, 630]);
  assert.equal(ctx.calls.fills[0], '#15803d');
  assert.deepEqual(ctx.calls.text.map((t) => t.text), ['Turni in reparto']);
  assert.equal(ctx.calls.text[0].color, '#ffffff');
  for (const { x, y } of ctx.calls.text) assert.ok(x > 0 && x < PREVIEW_WIDTH && y > 0 && y < PREVIEW_HEIGHT);
});

test('a colour that is not #rrggbb draws the default one, and without a 2D context nothing is drawn', () => {
  const ctx = fakeContext();
  drawPreview({ getContext: () => ctx }, 'Q', 'url(x)');
  assert.equal(ctx.calls.fills[0], '#3b4bc8');
  assert.equal(drawPreview({ getContext: () => null }, 'Q', '#15803d'), false);
  assert.equal(drawPreview({}, 'Q', '#15803d'), false);
});

test('an image of one\'s own is cut in the middle to the shape of the preview, never stretched', () => {
  assert.deepEqual(previewCrop(2400, 1260), { sx: 0, sy: 0, sw: 2400, sh: 1260 });
  assert.deepEqual(previewCrop(1200, 630), { sx: 0, sy: 0, sw: 1200, sh: 630 });
  assert.deepEqual(previewCrop(1000, 1000), { sx: 0, sy: 238, sw: 1000, sh: 525 }, 'square: top and bottom go');
  assert.deepEqual(previewCrop(3000, 1000), { sx: 548, sy: 0, sw: 1905, sh: 1000 }, 'very wide: the sides go');
});
