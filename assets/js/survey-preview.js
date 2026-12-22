import { SURVEY_ACCENT } from './schema.js';
import { accentCheck } from './survey-checks.js';

// Immagine dell'anteprima del link (WhatsApp, Telegram, email): titolo del questionario sul suo colore, con la scheda delle
// risposte a pillola come le immagini di q.html. Il sito la disegna e la carica; il Worker del link (worker/link.mjs) la
// trova allo stesso percorso che calcola il database (survey_preview_path in supabase/schema.sql).

export const PREVIEW_WIDTH = 1200;
export const PREVIEW_HEIGHT = 630;

// Cambia se cambia il disegno: tutte le anteprime si rifanno con il nome nuovo. Uguale nel database.
const VERSION = 'anteprima-v1';
const ACCENT_RE = /^#[0-9a-f]{6}$/;
const SIZES = [72, 64, 56, 48];
const TITLE_WIDTH = 1040;
const TITLE_LINES = 3;
const GAP = 40;
const CARD = { w: 380, pad: 22, row: 48, gap: 12 };
const CARD_HEIGHT = CARD.pad * 2 + CARD.row * 3 + CARD.gap * 2;
const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif';

// Parte dell'immagine propria che entra nell'anteprima: tagliata al centro nella forma 1200 × 630, mai schiacciata.
export function previewCrop(width, height) {
  if (width * PREVIEW_HEIGHT > height * PREVIEW_WIDTH) {
    const sw = Math.round((height * PREVIEW_WIDTH) / PREVIEW_HEIGHT);
    return { sx: Math.round((width - sw) / 2), sy: 0, sw, sh: height };
  }
  const sh = Math.round((width * PREVIEW_HEIGHT) / PREVIEW_WIDTH);
  return { sx: 0, sy: Math.round((height - sh) / 2), sw: width, sh };
}

export const previewAccent = (accent) => (ACCENT_RE.test(accent) ? accent : SURVEY_ACCENT);

export async function previewPath(surveyId, title, accent) {
  const bytes = new TextEncoder().encode([VERSION, surveyId, title, previewAccent(accent)].join('\n'));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hex = [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${surveyId}/${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}.jpg`;
}

function ellipsize(measure, line, maxWidth) {
  const chars = [...line];
  while (chars.length && measure(`${chars.join('')}…`) > maxWidth) chars.pop();
  return `${chars.join('').trimEnd()}…`;
}

function wrap(measure, text, maxWidth, maxLines) {
  const lines = [];
  for (const word of String(text ?? '').trim().split(/\s+/).filter(Boolean)) {
    const last = lines.at(-1);
    if (last !== undefined && measure(`${last} ${word}`) <= maxWidth) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  let cut = lines.length > maxLines;
  const kept = lines.slice(0, maxLines);
  const out = kept.map((line, i) => {
    if (measure(line) <= maxWidth && !(cut && i === kept.length - 1)) return line;
    cut = true;
    return ellipsize(measure, line, maxWidth);
  });
  return { lines: out, cut };
}

export const wrapTitle = (measure, text, maxWidth, maxLines) => wrap(measure, text, maxWidth, maxLines).lines;

// at(size) dà la misura del testo a quella grandezza: la più grande a cui il titolo sta intero.
export function layoutTitle(at, title) {
  for (const size of SIZES) {
    const { lines, cut } = wrap(at(size), title, TITLE_WIDTH, TITLE_LINES);
    if (!cut) return { size, lines };
  }
  const size = SIZES.at(-1);
  return { size, lines: wrap(at(size), title, TITLE_WIDTH, TITLE_LINES).lines };
}

const font = (size) => `800 ${size}px ${FONT}`;

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawCard(ctx, x, y, accent, onAccent) {
  ctx.fillStyle = '#ffffff';
  roundRect(ctx, x, y, CARD.w, CARD_HEIGHT, 28);
  ctx.fill();
  const width = CARD.w - CARD.pad * 2;
  [0.8, 1, 0.6].forEach((share, i) => {
    const on = i === 1;
    const top = y + CARD.pad + i * (CARD.row + CARD.gap);
    roundRect(ctx, x + CARD.pad, top, width, CARD.row, CARD.row / 2);
    ctx.fillStyle = on ? accent : '#faf9f6';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = on ? accent : '#d9d6ce';
    ctx.stroke();
    const mark = { x: x + CARD.pad + width - 30, y: top + CARD.row / 2 };
    const line = (width - 90) * share;
    ctx.globalAlpha = on ? 0.55 : 1;
    ctx.fillStyle = on ? onAccent : '#d9d6ce';
    roundRect(ctx, x + CARD.pad + 20, mark.y - 5, line, 10, 5);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.beginPath();
    ctx.arc(mark.x, mark.y, 11, 0, Math.PI * 2);
    if (on) {
      ctx.fillStyle = onAccent;
      ctx.fill();
    } else {
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#8a867e';
      ctx.stroke();
    }
  });
}

// Disegna su canvas e dice se ci è riuscito: senza contesto 2D (browser vecchi, test) non c'è anteprima.
export function drawPreview(canvas, title, accent) {
  const ctx = typeof canvas?.getContext === 'function' ? canvas.getContext('2d') : null;
  if (!ctx) return false;
  canvas.width = PREVIEW_WIDTH;
  canvas.height = PREVIEW_HEIGHT;
  const color = previewAccent(accent);
  const { onAccent } = accentCheck(color);
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, PREVIEW_WIDTH, PREVIEW_HEIGHT);
  const { size, lines } = layoutTitle((s) => {
    ctx.font = font(s);
    return (text) => ctx.measureText(text).width;
  }, title);
  ctx.font = font(size);
  const lineHeight = Math.round(size * 1.12);
  const top = Math.round((PREVIEW_HEIGHT - (lines.length * lineHeight + GAP + CARD_HEIGHT)) / 2);
  ctx.fillStyle = onAccent;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  lines.forEach((line, i) => ctx.fillText(line, PREVIEW_WIDTH / 2, top + i * lineHeight));
  drawCard(ctx, (PREVIEW_WIDTH - CARD.w) / 2, top + lines.length * lineHeight + GAP, color, onAccent);
  return true;
}
