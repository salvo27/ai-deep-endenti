import { tx } from './i18n/index.js';

const routes = [];
let outlet = null;
let current = { path: null, key: null, cleanup: null };
let leaveGuard = null;
let notFound = null;
const changeListeners = new Set();

export function compile(pattern) {
  const keys = [];
  const parts = pattern
    .split('/')
    .filter(Boolean)
    .map((segment) => {
      const param = segment.match(/^:(\w+)(\?)?$/);
      if (!param) return `\\/${segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`;
      keys.push(param[1]);
      return param[2] ? '(?:\\/([^/]+))?' : '\\/([^/]+)';
    });
  return { re: new RegExp(`^${parts.join('') || '\\/'}\\/?$`), keys };
}

export function addRoute(pattern, view) {
  routes.push({ pattern, view, ...compile(pattern) });
}

// Indirizzo vecchio che porta a quello nuovo, con gli stessi parametri dopo «?» e senza una voce in più nella cronologia.
export function addRedirect(pattern, target) {
  routes.push({ pattern, redirect: target, ...compile(pattern) });
}

export function clearRoutes() {
  routes.length = 0;
}

export function parseHash(hash) {
  const raw = (hash || '').replace(/^#/, '') || '/';
  const [path, query = ''] = raw.split('?');
  return { path: path || '/', query: new URLSearchParams(query) };
}

export function match(path) {
  for (const route of routes) {
    const m = route.re.exec(path);
    if (!m) continue;
    const params = {};
    route.keys.forEach((key, i) => {
      if (m[i + 1] !== undefined) {
        try {
          params[key] = decodeURIComponent(m[i + 1]);
        } catch {
          params[key] = m[i + 1];
        }
      }
    });
    return { route, params };
  }
  return null;
}

export function setLeaveGuard(fn) {
  leaveGuard = fn;
}

/**
 * Asks the open page whether it can be left (unsaved changes), as every navigation does: true when it can, and its
 * question is then spent. For what leaves the page without changing the address (a change of project).
 */
export async function canLeave() {
  if (!leaveGuard) return true;
  const ok = await leaveGuard();
  if (ok) leaveGuard = null;
  return ok;
}

export function onRouteChange(fn) {
  changeListeners.add(fn);
  return () => changeListeners.delete(fn);
}

export function currentPath() {
  return current.path;
}

/** The address of the open page after #, with its query (for example /storico?tipo=idea). */
export function currentKey() {
  return current.key;
}

// Looks at every address before it is shown (app.js: the project in a link, the pages there are without a project).
// It gives the address to show, or null when it takes over and nothing is to be shown.
let intercept = null;

// Ogni voce della cronologia del sito ricorda la sua posizione: così «Indietro» sa se c'è una pagina del sito a cui tornare.
let navIndex = 0;

function markHistory() {
  const st = history.state;
  if (st && Number.isInteger(st.navIndex)) {
    navIndex = st.navIndex;
    return;
  }
  navIndex = current.path === null ? 0 : navIndex + 1;
  history.replaceState({ ...(st && typeof st === 'object' ? st : {}), navIndex }, '', location.href);
}

export function canGoBack() {
  return Number.isInteger(history.state?.navIndex) && history.state.navIndex > 0;
}

// The address of every page of the site this tab has shown, by its place in the history (navIndex). Only what this tab
// saw is known: after a reload the earlier pages are not, and whoever asks falls back to a plain navigation.
const seen = new Map();

/** The address (path and query) of the page `steps` places back in the history, if this tab showed it; otherwise null. */
export function keyBack(steps) {
  const index = history.state?.navIndex;
  if (!Number.isInteger(index) || !Number.isInteger(steps) || steps < 1 || index - steps < 0) return null;
  return seen.get(index - steps) ?? null;
}

// A page to show in place of an earlier entry of the history once «Indietro» has reached it (see returnTo).
let pendingReturn = null;

/**
 * Goes `steps` pages back in the history and shows `path` there, so that the pages in between (a form, a page reached
 * from it) are no longer behind «Indietro». With no steps to take, or not enough history, `path` replaces the open page.
 */
export function returnTo(steps, path) {
  const index = history.state?.navIndex;
  if (Number.isInteger(steps) && steps > 0 && Number.isInteger(index) && index - steps >= 0) {
    pendingReturn = { navIndex: index - steps, path };
    history.go(-steps);
    return undefined;
  }
  return navigate(path, { replace: true });
}

export function goBack(fallback) {
  if (canGoBack()) history.back();
  else if (fallback) location.hash = fallback.replace(/^#/, '');
}

export async function render(hash = location.hash) {
  if (pendingReturn) {
    const target = pendingReturn;
    pendingReturn = null;
    // Only the entry that returnTo went back to takes the new address; anything else (another tab of the history
    // reached meanwhile) shows as it is.
    if (history.state?.navIndex === target.navIndex) {
      history.replaceState(history.state, '', `#${target.path}`);
      hash = `#${target.path}`;
    }
  }
  if (intercept) {
    hash = intercept(hash);
    if (hash === null) return;
  }
  let { path, query } = parseHash(hash);
  let found = match(path);
  if (found?.route.redirect) {
    const search = query.toString();
    const target = search ? `${found.route.redirect}?${search}` : found.route.redirect;
    history.replaceState(history.state, '', `#${target}`);
    ({ path, query } = parseHash(target));
    found = match(path);
  }
  // L'avviso per le modifiche non salvate vale anche quando cambia solo la vista (per esempio ?vista=...).
  const key = query.toString() ? `${path}?${query}` : path;
  if (current.key !== null && key !== current.key && leaveGuard) {
    const ok = await leaveGuard();
    if (!ok) {
      history.replaceState(history.state, '', `#${current.key}`);
      return;
    }
    leaveGuard = null;
  }
  markHistory();
  current.cleanup?.();
  current = { path, key, cleanup: null };
  seen.set(navIndex, key);
  outlet.replaceChildren();
  outlet.scrollTop = 0;
  const view = found ? found.route.view : notFound;
  try {
    const cleanup = await view?.(outlet, found?.params || {}, query);
    current.cleanup = typeof cleanup === 'function' ? cleanup : null;
  } catch (error) {
    console.error('Page failed', error?.name);
    outlet.replaceChildren();
    outlet.append(Object.assign(document.createElement('p'), { className: 'error-box', textContent: error?.message || tx.errors.pageUnavailable }));
  }
  for (const fn of changeListeners) fn(path);
}

// Schede e filtri cambiano la vista della stessa pagina: sostituiscono la voce della cronologia invece di aggiungerne una,
// così «Indietro» porta alla pagina precedente e non alla scheda o al filtro di prima. I link interessati hanno data-replace.
function onReplaceClick(event) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const link = event.target.closest?.('a[data-replace]');
  const href = link?.getAttribute('href');
  if (!href?.startsWith('#/')) return;
  event.preventDefault();
  // La scheda già aperta non ridisegna la pagina: farebbe perdere le modifiche non salvate senza avviso.
  if (href === location.hash) return;
  navigate(href.slice(1), { replace: true });
}

let listening = false;

export function startRouter(target, { fallback, onAddress } = {}) {
  outlet = target;
  notFound = fallback || null;
  intercept = typeof onAddress === 'function' ? onAddress : null;
  if (!listening) {
    listening = true;
    window.addEventListener('hashchange', () => render());
    document.addEventListener('click', onReplaceClick);
  }
  return render();
}

// Una vista che cambia l'indirizzo da sola (per esempio la settimana mostrata) aggiorna anche la chiave della pagina,
// così l'avviso per le modifiche non salvate resta giusto.
export function replaceCurrent(path) {
  history.replaceState(history.state, '', `#${path}`);
  const parsed = parseHash(`#${path}`);
  current.path = parsed.path;
  current.key = parsed.query.toString() ? `${parsed.path}?${parsed.query}` : parsed.path;
  if (Number.isInteger(history.state?.navIndex)) seen.set(history.state.navIndex, current.key);
}

export function navigate(path, { replace = false } = {}) {
  if (replace) {
    history.replaceState(history.state, '', `#${path}`);
    return render();
  }
  if (`#${path}` === location.hash) return render();
  location.hash = path;
  return undefined;
}

export function stopRouter() {
  current.cleanup?.();
  current = { path: null, key: null, cleanup: null };
  leaveGuard = null;
  intercept = null;
  pendingReturn = null;
  seen.clear();
}
