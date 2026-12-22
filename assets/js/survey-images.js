import { api } from './lib/api.js';
import { tx } from './i18n/index.js';
import { resizeNoteImage } from './notes.js';
import { canWrite, currentProjectId, readLocal, writeLocal } from './store.js';
import { PREVIEW_HEIGHT, PREVIEW_WIDTH, previewCrop, previewPath } from './survey-preview.js';

// Immagine della schermata iniziale dei questionari: JPEG ridotto e ripulito nel browser come quelli delle note,
// nello spazio pubblico «questionari-immagini», percorso <questionario>/<uuid>.jpg.

export async function uploadSurveyCover(surveyId, file) {
  const blob = await resizeNoteImage(file);
  const path = `${surveyId}/${crypto.randomUUID()}.jpg`;
  await api.uploadSurveyImage(path, blob);
  urls.set(path, Promise.resolve(URL.createObjectURL(blob)));
  return path;
}

const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MAX_BYTES = 900 * 1024;

// Immagine propria dell'anteprima: tagliata al centro a 1200 × 630 e ricodificata in JPEG, senza i metadati dell'originale.
async function cropPreviewImage(source) {
  const texts = tx.notes.images;
  if (!source || !/^image\//.test(source.type || '')) throw new Error(texts.chooseImage);
  if (source.size > MAX_FILE_BYTES) throw new Error(texts.tooLarge);
  let bitmap;
  try {
    bitmap = await createImageBitmap(source);
  } catch {
    throw new Error(texts.unsupported);
  }
  try {
    const canvas = document.createElement('canvas');
    canvas.width = PREVIEW_WIDTH;
    canvas.height = PREVIEW_HEIGHT;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error(texts.cannotProcess);
    const { sx, sy, sw, sh } = previewCrop(bitmap.width, bitmap.height);
    ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, PREVIEW_WIDTH, PREVIEW_HEIGHT);
    for (const quality of [0.85, 0.7, 0.55]) {
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (blob && blob.size <= MAX_BYTES) return blob;
    }
  } finally {
    bitmap.close?.();
  }
  throw new Error(texts.cannotReduce);
}

export async function uploadSurveyPreviewImage(surveyId, file) {
  const blob = await cropPreviewImage(file);
  const path = `${surveyId}/${crypto.randomUUID()}.jpg`;
  await api.uploadSurveyImage(path, blob);
  urls.set(path, Promise.resolve(URL.createObjectURL(blob)));
  return path;
}

// Anteprima del link già disegnata su canvas: si carica solo se manca, al percorso che il Worker cerca.
export async function uploadSurveyPreview(survey, canvas) {
  const path = await previewPath(survey.id, survey.title, survey.data?.appearance?.accent);
  if (await api.surveyImageExists(path)) return false;
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
  if (!blob) return false;
  await api.uploadSurveyImage(path, blob);
  return true;
}

const urls = new Map();

// Il sito non carica immagini da altri indirizzi: si scaricano e si mostrano come blob.
export function surveyCoverUrl(path) {
  if (!urls.has(path)) {
    urls.set(
      path,
      api
        .downloadSurveyImage(path)
        .then((blob) => URL.createObjectURL(blob))
        .catch(() => {
          urls.delete(path);
          return null;
        }),
    );
  }
  return urls.get(path);
}

const SWEEP_EVERY = 12 * 3600 * 1000;

// Pulizia periodica: immagini che nessun questionario usa più (cambiate, tolte o mai salvate), caricate da più di 24 ore.
// Only those of the open project, each project with its own turn; without a project nothing is swept.
export async function sweepSurveyImages() {
  const project = currentProjectId();
  if (!project || !canWrite()) return 0;
  const key = `pulizieImmaginiQuestionari:${project}`;
  const last = Number(readLocal(key, 0)) || 0;
  if (Date.now() - last < SWEEP_EVERY) return 0;
  writeLocal(key, Date.now());
  try {
    const orphans = await api.surveyImageOrphans(null, project);
    for (let i = 0; i < orphans.length; i += 100) await api.removeSurveyImages(orphans.slice(i, i + 100));
    return orphans.length;
  } catch {
    return 0;
  }
}
