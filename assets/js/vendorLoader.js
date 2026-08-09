// ==========================================================================
// VENDOR LOADER — lazy-loads the two optional third-party libraries (XLSX /
// SheetJS for Excel import-export, SortableJS for wallet drag-reorder)
// only when a feature that actually needs one of them runs, instead of on
// every app startup (Phase 5 of the performance audit — these two were
// ~390KB combined of parsed/executed JS that most sessions never touch).
//
// Chart.js is NOT handled here — it's needed for the Dashboard's charts on
// first paint, so it stays as an eager <script> in index.html.
//
// Offline note: these are still loaded from the same CDN URLs the app has
// always used (there's no local vendor copy of either library checked into
// this project to point at instead — see the Phase 5 report for why). The
// service worker's existing install-time precache + stale-while-revalidate
// handling of these exact URLs is unchanged, so after one successful online
// visit both files are already sitting in the Cache Storage; the dynamic
// <script> tag this module injects on first real use is served from that
// cache instantly, offline included, with no extra SW changes needed.
// ==========================================================================

const XLSX_URL = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
const SORTABLE_URL = 'https://cdnjs.cloudflare.com/ajax/libs/Sortable/1.15.2/Sortable.min.js';

let xlsxPromise = null;
let sortablePromise = null;

function injectScript(src) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`Failed to load ${src}`));
    document.body.appendChild(script);
  });
}

/** Resolves once window.XLSX is available. Safe to call from multiple
 *  places at once, or repeatedly across the session — the <script> tag is
 *  only ever injected once; every caller (concurrent or later) shares the
 *  same load, and a resolved load short-circuits immediately on every
 *  subsequent call. On failure (e.g. genuinely offline on a first-ever use,
 *  before anything has been cached) the shared promise is cleared so the
 *  next attempt can retry instead of being stuck on a rejected promise
 *  forever. */
export function loadXLSX() {
  if (window.XLSX) return Promise.resolve();
  if (!xlsxPromise) {
    xlsxPromise = injectScript(XLSX_URL).catch(err => { xlsxPromise = null; throw err; });
  }
  return xlsxPromise;
}

/** Same contract as loadXLSX(), for SortableJS. */
export function loadSortable() {
  if (window.Sortable) return Promise.resolve();
  if (!sortablePromise) {
    sortablePromise = injectScript(SORTABLE_URL).catch(err => { sortablePromise = null; throw err; });
  }
  return sortablePromise;
}
