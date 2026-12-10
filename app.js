import { CONFIG } from './config.js';
import { api, auth, newRequestId, normalizeLead, setUnauthorizedHandler } from './api.js';

/* ================================================================== */
/* Constants                                                           */
/* ================================================================== */
const FIELDS = ['lead_category', 'qualification_notes', 'year_of_ug_graduation', 'outcomes_category'];
const FIELD_LABEL = {
  lead_category: 'Lead Category',
  qualification_notes: 'Qualification Notes',
  year_of_ug_graduation: 'UG Graduation Year',
  outcomes_category: 'Outcomes Category',
};
const NOTES = ['Old', 'Fresher', 'Forge', 'Currently enrolled', 'Veteran', 'Broken link', 'Poor profile'];
const NOTES_MAX = 500;
const REQUIRED = new Set(['lead_category', ...(Array.isArray(CONFIG.REQUIRED_FIELDS) ? CONFIG.REQUIRED_FIELDS : [])]);
const SUCCESS_FLASH_MS = 1200;
const STATUS = {
  queued: { label: 'AI not run yet', icon: 'clock', tone: 'grey' },
  processing: { label: 'AI running', icon: 'spinner', tone: 'info' },
  ready: { label: 'Ready for review', icon: 'checkCircle', tone: 'ok' },
  forge: { label: 'Forge', icon: 'diamond', tone: 'purple' },
  reviewed: { label: 'Reviewed', icon: 'eye', tone: 'info' },
  failed: { label: 'Needs input', icon: 'alert', tone: 'warn' },
  no_linkedin: { label: 'Needs input', icon: 'alert', tone: 'warn' },
  write_failed: { label: 'Write failed', icon: 'x', tone: 'danger' },
  synced: { label: 'Synced', icon: 'check', tone: 'ok' },
};
const STATUS_FILTER = [
  ['ready', 'Ready for review'], ['forge', 'Forge'], ['reviewed', 'Reviewed'], ['queued', 'AI not run yet'],
  ['processing', 'AI running'], ['failed', 'Automation failed'], ['no_linkedin', 'No LinkedIn URL'],
  ['write_failed', 'Write failed'],
];
// Created-date filter presets (local time)
const CREATED_RANGES = [
  ['all', 'Any created date'], ['today', 'Created today'], ['yesterday', 'Created yesterday'],
  ['7d', 'Last 7 days'], ['30d', 'Last 30 days'], ['month', 'This month'], ['older30', 'Older than 30 days'],
];
// MAT funnel badge colours (codes are shown as-is)
const MAT_CLASS = { TNB: 'cat-low', TS: 'cat-medium', TSNC: 'cat-lower-medium', TC: 'cat-high' };
const TAB_OF = {
  ready: 'review', forge: 'review', reviewed: 'review', synced: 'review',
  queued: 'review', processing: 'review',
  failed: 'attention', no_linkedin: 'attention', write_failed: 'attention',
};
const TABS = [
  { id: 'review', label: 'To Review' },
  { id: 'attention', label: 'Needs Attention' },
  { id: 'done', label: 'Done' },
];
const KEYS = { filters: 'lqc.filters', edits: 'lqc.edits', done: 'lqc.done', theme: 'lqc.theme' };
const DEFAULT_FILTERS = { q: '', status: 'all', category: 'all', band: 'all', note: 'all', mat: 'all', created: 'all', sort: 'conf-asc', tab: 'review' };
// [select id, filter key] for every dropdown in the filter bar
const FILTER_SELECTS = [['#f-status', 'status'], ['#f-category', 'category'], ['#f-band', 'band'], ['#f-note', 'note'], ['#f-mat', 'mat'], ['#f-created', 'created'], ['#f-sort', 'sort']];
const DAY = 86_400_000;
const EMAIL_RE = /^[^\s@<>()"',;:]+@[^\s@<>()"',;:]+\.[^\s@<>()"',;:]{2,}$/;

/* ================================================================== */
/* Inline SVG icons (static paths only, never built from lead data)    */
/* ================================================================== */
const SVG_NS = 'http://www.w3.org/2000/svg';
const P = (d) => ['path', { d }];
const C = (cx, cy, r) => ['circle', { cx, cy, r }];
const ICONS = {
  check: [P('M20 6 9 17l-5-5')],
  bang: [P('M12 5v9'), P('M12 19h.01')],
  x: [P('M18 6 6 18'), P('m6 6 12 12')],
  info: [C(12, 12, 10), P('M12 16v-4'), P('M12 8h.01')],
  clock: [C(12, 12, 10), P('M12 6v6l4 2')],
  checkCircle: [C(12, 12, 10), P('m9 12 2 2 4-4')],
  alert: [P('m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z'), P('M12 9v4'), P('M12 17h.01')],
  diamond: [P('M2.7 10.3a2.41 2.41 0 0 0 0 3.41l7.59 7.59a2.41 2.41 0 0 0 3.41 0l7.59-7.59a2.41 2.41 0 0 0 0-3.41L13.7 2.71a2.41 2.41 0 0 0-3.41 0Z')],
  eye: [P('M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z'), C(12, 12, 3)],
  copy: [['rect', { x: 8, y: 8, width: 14, height: 14, rx: 2 }], P('M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2')],
  external: [P('M15 3h6v6'), P('M10 14 21 3'), P('M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6')],
  fileText: [P('M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z'), P('M14 2v4a2 2 0 0 0 2 2h4'), P('M16 13H8'), P('M16 17H8'), P('M10 9H8')],
  chevronDown: [P('m6 9 6 6 6-6')],
  arrowRight: [P('M5 12h14'), P('m12 5 7 7-7 7')],
  sun: [C(12, 12, 4), P('M12 2v2'), P('M12 20v2'), P('m4.93 4.93 1.41 1.41'), P('m17.66 17.66 1.41 1.41'), P('M2 12h2'), P('M20 12h2'), P('m6.34 17.66-1.41 1.41'), P('m19.07 4.93-1.41 1.41')],
  moon: [P('M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z')],
  refresh: [P('M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8'), P('M21 3v5h-5'), P('M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16'), P('M8 16H3v5')],
  lock: [['rect', { x: 3, y: 11, width: 18, height: 11, rx: 2 }], P('M7 11V7a5 5 0 0 1 10 0v4')],
  help: [C(12, 12, 10), P('M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3'), P('M12 17h.01')],
  users: [P('M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2'), C(9, 7, 4), P('M22 21v-2a4 4 0 0 0-3-3.87'), P('M16 3.13a4 4 0 0 1 0 7.75')],
  sparkles: [P('M12 3 13.9 8.8 20 10l-6.1 1.2L12 17l-1.9-5.8L4 10l6.1-1.2Z')],
  inbox: [P('M22 12h-6l-2 3h-4l-2-3H2'), P('M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11Z')],
  calendar: [['rect', { x: 3, y: 4, width: 18, height: 18, rx: 2 }], P('M16 2v4'), P('M8 2v4'), P('M3 10h18')],
  funnel: [P('M22 3H2l8 9.46V19l4 2v-8.54L22 3z')],
};
function icon(name, size = 16) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  for (const [k, v] of Object.entries({
    viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor',
    'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false', class: 'icon',
  })) svg.setAttribute(k, String(v));
  for (const [tag, attrs] of ICONS[name] || []) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    svg.append(el);
  }
  return svg;
}

/* ================================================================== */
/* Storage (localStorage, always wrapped)                              */
/* ================================================================== */
const store = {
  get(key, fallback) {
    try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch { return fallback; }
  },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* quota / private mode */ } },
  remove(key) { try { localStorage.removeItem(key); } catch { /* ignore */ } },
};

function pruneEdits(o) {
  const out = {};
  if (o && typeof o === 'object') {
    for (const [id, e] of Object.entries(o)) {
      if (!e || typeof e !== 'object' || Date.now() - (Number(e.updatedAt) || 0) > 14 * DAY) continue;
      const clean = { updatedAt: Number(e.updatedAt), reviewed: e.reviewed === true };
      for (const f of [...FIELDS, 'year_input']) if (typeof e[f] === 'string') clean[f] = e[f].slice(0, NOTES_MAX);
      out[id] = clean;
    }
  }
  return out;
}
function pruneDone(o) {
  const out = {};
  if (o && typeof o === 'object') {
    for (const [id, d] of Object.entries(o)) {
      if (d && typeof d === 'object' && Date.now() - (Number(d.at) || 0) < 7 * DAY) out[id] = d;
    }
  }
  return out;
}
function sanitizeFilters(o) {
  const out = {};
  if (o && typeof o === 'object') {
    for (const k of Object.keys(DEFAULT_FILTERS)) if (typeof o[k] === 'string') out[k] = o[k].slice(0, 200);
  }
  return out;
}

/* ================================================================== */
/* State                                                               */
/* ================================================================== */
const state = {
  meta: null,
  leads: new Map(),
  dupUrls: new Set(),
  loaded: false,
  loading: false,
  lastUpdated: null,
  edits: pruneEdits(store.get(KEYS.edits, {})),
  done: pruneDone(store.get(KEYS.done, {})),
  filters: { ...DEFAULT_FILTERS, ...sanitizeFilters(store.get(KEYS.filters, {})) },
  page: 1,
  lastTotal: 0,
  bulkMode: false,
  selected: new Set(),
  inflight: new Set(),
  flash: new Map(),          // leadId -> time written (brief success state before moving to Done)
  writeErrors: new Map(),
  pendingRequest: new Map(), // leadId -> { sig, id } so a retry of the same change reuses its requestId
  pollTimer: null,
  backoffUntil: 0,
};
const saveEdits = () => store.set(KEYS.edits, state.edits);
const saveDone = () => store.set(KEYS.done, state.done);
const saveFilters = () => store.set(KEYS.filters, state.filters);
const ensureEdit = (id) => state.edits[id] || (state.edits[id] = {});

/* ================================================================== */
/* DOM helpers (no innerHTML anywhere; all text goes in as text nodes) */
/* ================================================================== */
const $ = (sel, root = document) => root.querySelector(sel);

function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  let deferredValue;
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k === 'value') deferredValue = v;
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, String(v));
    }
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  if (deferredValue !== undefined) el.value = deferredValue;
  return el;
}
const sid = (id) => String(id).replace(/[^A-Za-z0-9_-]/g, '_');
const truncate = (str, n) => (str.length > n ? `${str.slice(0, n - 1)}…` : str);
function middleTruncate(str, n) {
  if (str.length <= n) return str;
  const head = Math.ceil((n - 1) * 0.6);
  const tail = n - 1 - head;
  return `${str.slice(0, head)}…${str.slice(-tail)}`;
}
const fmtTime = (ts) => new Date(ts).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const fmtClock = (ts) => new Date(ts).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
const fmtDate = (ts) => new Date(ts).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
const startOfDay = (ts) => new Date(ts).setHours(0, 0, 0, 0);
function daysAgo(ts) {
  const d = Math.round((startOfDay(Date.now()) - startOfDay(ts)) / DAY);
  if (d <= 0) return 'today';
  if (d === 1) return 'yesterday';
  return `${d}d ago`;
}
// Does a created-at timestamp fall in the chosen preset range?
function inCreatedRange(ts, key) {
  if (key === 'all') return true;
  if (!ts) return false;
  const today = startOfDay(Date.now());
  const d29 = today - 29 * DAY;
  switch (key) {
    case 'today': return ts >= today;
    case 'yesterday': return ts >= today - DAY && ts < today;
    case '7d': return ts >= today - 6 * DAY;
    case '30d': return ts >= d29;
    case 'month': { const m = new Date(); m.setDate(1); m.setHours(0, 0, 0, 0); return ts >= m.getTime(); }
    case 'older30': return ts < d29;
    default: return true;
  }
}
const recordUrl = (id) => CONFIG.SUPERLEAP_RECORD_URL.replace('{id}', encodeURIComponent(id));
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const errorMessage = (err) => (err && typeof err.message === 'string' ? err.message : 'Unexpected error.');

/* ================================================================== */
/* Toasts                                                              */
/* ================================================================== */
function toast(message, type = 'info') {
  const root = $('#toasts');
  while (root.children.length >= 4) root.firstElementChild.remove();
  const el = h('div', { class: `toast toast-${type}`, role: type === 'error' ? 'alert' : 'status' },
    h('span', { class: 'toast-icon' }, icon(type === 'success' ? 'check' : type === 'error' ? 'bang' : 'info', 14)),
    h('span', { class: 'toast-msg' }, message),
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Dismiss notification', onclick: () => dismiss() }, icon('x', 14)));
  root.append(el);
  const t = setTimeout(dismiss, type === 'error' ? 6000 : 4000);
  function dismiss() {
    clearTimeout(t);
    el.classList.add('leaving');
    setTimeout(() => el.remove(), 160);
  }
}

/* ================================================================== */
/* Modal (focus trap, Esc, focus restore, background inert)            */
/* Used for Move, Reasoning, Help and bulk progress only.              */
/* ================================================================== */
let activeModal = null;
let modalSeq = 0;

function openModal({ title, body, actions = [{ label: 'Close' }], wide = false, dismissible = true }) {
  if (activeModal) activeModal.close();
  const returnFocus = document.activeElement;
  const titleId = `modal-title-${++modalSeq}`;
  const footer = h('div', { class: 'modal-foot' });
  const closeBtn = h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close dialog' }, icon('x', 18));
  const bodyEl = h('div', { class: 'modal-body', tabindex: '0' }, body);
  const dialog = h('div', { class: `modal${wide ? ' modal-wide' : ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId },
    h('div', { class: 'modal-head' }, h('h2', { id: titleId }, title), closeBtn),
    bodyEl, footer);
  const backdrop = h('div', { class: 'modal-backdrop' }, dialog);
  let busy = false;
  let canDismiss = dismissible;

  const mkBtn = (a) => {
    const variant = a.variant === 'primary' ? 'btn-primary' : a.variant === 'danger' ? 'btn-danger' : 'btn-outline';
    const b = h('button', { type: 'button', class: `btn ${variant}`, disabled: !!a.disabled, dataset: a.autofocus ? { autofocus: '1' } : null }, a.label);
    b.addEventListener('click', () => (a.onClick ? a.onClick(ctrl) : ctrl.close()));
    return b;
  };

  const ctrl = {
    dialog,
    body: bodyEl,
    close() {
      if (activeModal !== ctrl) return;
      activeModal = null;
      document.removeEventListener('keydown', onKey, true);
      backdrop.classList.add('leaving');
      setTimeout(() => backdrop.remove(), 150);
      $('#app').inert = false;
      document.body.classList.remove('modal-open');
      if (returnFocus && document.contains(returnFocus) && !returnFocus.disabled) returnFocus.focus();
      else $('#list .card')?.focus();
    },
    setBusy(b) {
      busy = b;
      footer.querySelectorAll('button').forEach((x) => { x.disabled = b; });
      closeBtn.disabled = b;
      dialog.setAttribute('aria-busy', String(b));
    },
    setDismissible(b) { canDismiss = b; closeBtn.disabled = !b; },
    setActions(list) { footer.replaceChildren(...list.map(mkBtn)); },
  };

  function onKey(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (canDismiss && !busy) ctrl.close();
      return;
    }
    if (e.key !== 'Tab') return;
    const focusables = [...dialog.querySelectorAll(
      'a[href], button:not([disabled]), select:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    )].filter((el) => el.offsetParent !== null);
    if (!focusables.length) { e.preventDefault(); return; }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (!dialog.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
    else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }

  ctrl.setActions(actions);
  closeBtn.addEventListener('click', () => { if (canDismiss && !busy) ctrl.close(); });
  backdrop.addEventListener('mousedown', (e) => { if (e.target === backdrop && canDismiss && !busy) ctrl.close(); });
  document.addEventListener('keydown', onKey, true);
  $('#modal-root').append(backdrop);
  $('#app').inert = true;
  document.body.classList.add('modal-open');
  activeModal = ctrl;
  requestAnimationFrame(() => {
    (dialog.querySelector('[data-autofocus]') || footer.querySelector('button') || closeBtn).focus();
  });
  return ctrl;
}

/* ================================================================== */
/* Options (from SuperLeap via /console/meta, with config fallback)    */
/* ================================================================== */
function sortYears(list) {
  const nums = list.filter((y) => /^\d{4}$/.test(y)).sort((a, b) => Number(b) - Number(a));
  return [...nums, ...list.filter((y) => !/^\d{4}$/.test(y))];
}
function normalizeMeta(raw) {
  const fb = CONFIG.FALLBACK;
  const usedFallback = [];
  const arr = (v, fallback, name) => {
    if (Array.isArray(v) && v.length) {
      return [...new Set(v.map((x) => String(x ?? '').trim()).filter(Boolean))].slice(0, 300);
    }
    usedFallback.push(name);
    return (fallback || []).slice();
  };
  const categories = arr(raw?.categories, fb.categories, 'categories').filter((c) => CONFIG.VISIBLE_CATEGORIES.includes(c));
  return {
    categories: categories.length ? categories : CONFIG.VISIBLE_CATEGORIES.slice(),
    outcomes: arr(raw?.outcomes, fb.outcomes, 'outcomes'),
    ugYears: sortYears(arr(raw?.ugYears, fb.ugYears, 'UG years')),
    programs: arr(raw?.programs, fb.programs, 'programs'),
    matFunnels: arr(raw?.matFunnels, fb.matFunnels, 'MAT funnels'),
    usedFallback,
  };
}
const opts = () => state.meta || normalizeMeta(null);

// SuperLeap's year field is a picklist (2000–2028 plus "2028 and beyond"), so a typed year is mapped onto it.
function mapYear(y, options) {
  if (!/^\d{4}$/.test(y)) return '';
  if (options.includes(y)) return y;
  const beyond = options.find((o) => /^\d{4} and beyond$/.test(o));
  if (beyond && Number(y) > parseInt(beyond, 10)) return beyond;
  return '';
}

/* ================================================================== */
/* Lead logic                                                          */
/* ================================================================== */
const isForge = (l) => l.qualificationNotes === 'Forge' && !l.aiCategory;
const aiPending = (l) => l.status === 'queued' || l.status === 'processing';

function cardState(l) {
  if (state.flash.has(l.leadId)) return 'synced';
  if (state.writeErrors.has(l.leadId)) return 'write_failed';
  if (l.status === 'failed' || l.status === 'no_linkedin') return l.status;
  if (state.edits[l.leadId]?.reviewed) return 'reviewed';
  if (aiPending(l)) return l.status;
  if (isForge(l)) return 'forge';
  return 'ready';
}

function defaults(l) {
  const o = opts();
  const pick = (list, ...cands) => cands.find((c) => c && list.includes(c)) || '';
  return {
    lead_category: pick(o.categories, l.aiCategory),
    qualification_notes: l.qualificationNotes || l.current.qualification_notes || '',
    year_of_ug_graduation: pick(o.ugYears, mapYear(l.aiUgYear, o.ugYears), l.current.year_of_ug_graduation),
    outcomes_category: pick(o.outcomes, l.aiOutcomes, l.current.outcomes_category),
  };
}
// What the year box shows: the typed text, or the default year when it is a plain number.
function yearInput(l) {
  const e = state.edits[l.leadId];
  if (e && typeof e.year_input === 'string') return e.year_input;
  const d = defaults(l).year_of_ug_graduation;
  return /^\d{4}$/.test(d) ? d : '';
}
function yearProblem(raw) {
  if (!raw) return '';
  if (!/^\d{4}$/.test(raw)) return 'Enter a 4-digit year';
  if (Number(raw) > new Date().getFullYear() + 6) return 'That year is too far ahead';
  if (!mapYear(raw, opts().ugYears)) return 'SuperLeap only accepts 2000 or later';
  return '';
}
function values(l) {
  const e = state.edits[l.leadId] || {};
  const d = defaults(l);
  const out = {};
  for (const f of FIELDS) out[f] = typeof e[f] === 'string' ? e[f] : d[f];
  if (typeof e.year_input === 'string') out.year_of_ug_graduation = yearProblem(e.year_input) ? '' : mapYear(e.year_input, opts().ugYears);
  out.qualification_notes = out.qualification_notes.trim();
  return out;
}
function changes(l) {
  const v = values(l);
  const out = {};
  for (const f of FIELDS) if (v[f] && v[f] !== l.current[f]) out[f] = v[f];
  return out;
}
// Returns why the tick can't write yet, or '' when it can.
function writeBlocker(l) {
  const v = values(l);
  const o = opts();
  if (!o.categories.includes(v.lead_category)) return 'Select a category first';
  const yp = yearProblem(yearInput(l));
  if (yp) return yp;
  if (REQUIRED.has('year_of_ug_graduation') && !v.year_of_ug_graduation) return 'Enter graduation year';
  if (REQUIRED.has('outcomes_category') && !o.outcomes.includes(v.outcomes_category)) return 'Select outcomes category';
  if (v.qualification_notes.length > NOTES_MAX) return 'Qualification note is too long';
  if (!Object.keys(changes(l)).length) return 'Nothing to write: values already match SuperLeap';
  return '';
}
function canWrite(l) {
  return !state.inflight.has(l.leadId) && !state.flash.has(l.leadId) && !writeBlocker(l);
}
function requestIdFor(id, ch) {
  const sig = JSON.stringify(ch);
  const p = state.pendingRequest.get(id);
  if (p && p.sig === sig) return p.id;
  const next = { sig, id: newRequestId() };
  state.pendingRequest.set(id, next);
  return next.id;
}
const band = (score) => (score == null ? 'none' : score < 0.5 ? 'low' : score < 0.75 ? 'mid' : 'high');
const normUrl = (u) => u.toLowerCase().split(/[?#]/)[0].replace(/\/+$/, '');

function activeLeads() {
  return [...state.leads.values()].filter((l) => !state.done[l.leadId]);
}
function filtersActive() {
  const f = state.filters;
  return !!(f.q.trim() || f.status !== 'all' || f.category !== 'all' || f.band !== 'all' || f.note !== 'all'
    || f.mat !== 'all' || f.created !== 'all');
}
function matches(l) {
  const f = state.filters;
  if (f.status !== 'all' && cardState(l) !== f.status) return false;
  if (f.category !== 'all') {
    if (f.category === 'forge') { if (!isForge(l)) return false; }
    else if (f.category === 'none') { if (l.aiCategory || isForge(l)) return false; }
    else if (l.aiCategory !== f.category) return false;
  }
  if (f.band !== 'all' && band(l.confidenceScore) !== f.band) return false;
  if (f.note !== 'all') {
    if (f.note === 'blank' ? !!l.qualificationNotes : l.qualificationNotes !== f.note) return false;
  }
  if (f.mat !== 'all') {
    if (f.mat === 'none' ? !!l.matFunnel : l.matFunnel !== f.mat) return false;
  }
  if (!inCreatedRange(l.createdAt, f.created)) return false;
  const q = f.q.trim().toLowerCase();
  if (q && ![l.name, l.email, l.linkedinUrl, l.leadId].some((x) => x.toLowerCase().includes(q))) return false;
  return true;
}
function visibleLeads() {
  const tab = state.filters.tab;
  const arr = activeLeads().filter((l) => TAB_OF[cardState(l)] === tab && matches(l));
  const conf = (l, dir) => (l.confidenceScore == null ? (dir > 0 ? 2 : -1) : l.confidenceScore);
  const sorters = {
    'conf-asc': (a, b) => conf(a, 1) - conf(b, 1) || a.name.localeCompare(b.name),
    'conf-desc': (a, b) => conf(b, -1) - conf(a, -1) || a.name.localeCompare(b.name),
    newest: (a, b) => b.createdAt - a.createdAt,
    oldest: (a, b) => a.createdAt - b.createdAt,
    name: (a, b) => a.name.localeCompare(b.name),
  };
  return arr.sort(sorters[state.filters.sort] || sorters['conf-asc']);
}

/* ================================================================== */
/* Rendering                                                           */
/* ================================================================== */
function render() {
  const ae = document.activeElement;
  const key = ae && $('#app').contains(ae) ? ae.dataset?.focus : null;
  renderStats();
  renderTabs();
  renderBulk();
  renderList();
  renderMetaLine();
  if (key) {
    let el = document.querySelector(`#app [data-focus="${CSS.escape(key)}"]`);
    if (!el || el.disabled) {
      const id = key.slice(key.indexOf(':') + 1);
      el = document.querySelector(`#app [data-focus="${CSS.escape(`card:${id}`)}"]`);
    }
    if (el && el !== document.activeElement) el.focus({ preventScroll: true });
  }
}

// Redraw one card in place (used while typing a year) and keep the cursor where it was.
function rerenderCard(id) {
  const old = document.querySelector(`#list .card[data-lead="${CSS.escape(id)}"]`);
  const l = state.leads.get(id);
  if (!old || !l) { render(); return; }
  const ae = document.activeElement;
  const key = old.contains(ae) ? ae.dataset?.focus : null;
  const caret = key && typeof ae.selectionStart === 'number' ? ae.selectionStart : null;
  const fresh = renderCard(l);
  old.replaceWith(fresh);
  if (key) {
    const el = fresh.querySelector(`[data-focus="${CSS.escape(key)}"]`);
    if (el) {
      el.focus({ preventScroll: true });
      if (caret != null && el.setSelectionRange) { try { el.setSelectionRange(caret, caret); } catch { /* ignore */ } }
    }
  }
}

function renderMetaLine() {
  const parts = [];
  if (state.lastUpdated) {
    parts.push(`Updated ${state.lastUpdated.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`);
  }
  if (needsPolling() && !document.hidden) parts.push('auto-refresh on');
  $('#last-updated').textContent = parts.join(' · ');
  const btn = $('#refresh-btn');
  btn.disabled = state.loading;
  btn.replaceChildren(state.loading ? h('span', { class: 'spinner spinner-sm', 'aria-hidden': 'true' }) : icon('refresh', 16),
    h('span', null, state.loading ? 'Refreshing…' : 'Refresh'));
}

function counts() {
  const c = { total: 0, waiting: 0, ready: 0, failed: 0, syncedToday: 0 };
  for (const l of activeLeads()) {
    c.total++;
    const st = cardState(l);
    if (TAB_OF[st] === 'attention') c.failed++;
    else if (aiPending(l)) c.waiting++;
    else c.ready++;
  }
  const today = startOfDay(Date.now());
  for (const d of Object.values(state.done)) if (d.kind === 'synced' && d.at >= today) c.syncedToday++;
  return c;
}

function renderStats() {
  const c = counts();
  const tiles = [
    ['Empty-category leads', c.total, '', 'users'],
    ['Awaiting automation', c.waiting, 'stat-info', 'clock'],
    ['AI-qualified', c.ready, 'stat-ok', 'sparkles'],
    ['Synced today', c.syncedToday, 'stat-primary', 'check'],
    ['Failed', c.failed, c.failed ? 'stat-warn' : '', 'alert'],
  ];
  $('#stats').replaceChildren(...tiles.map(([label, val, cls, ic]) =>
    h('div', { class: `stat ${cls}` },
      h('span', { class: 'stat-label' }, icon(ic, 14), label),
      h('span', { class: 'stat-value' }, state.loaded ? String(val) : '–'))));
}

// Tab counts follow the active filters (search, status, category, confidence, note, MAT funnel, created date).
// The Done count is not filtered: done entries only keep the written values.
function tabCounts() {
  const c = { review: 0, attention: 0, done: Object.keys(state.done).length };
  for (const l of activeLeads()) if (matches(l)) c[TAB_OF[cardState(l)]]++;
  return c;
}

function renderTabs() {
  const c = tabCounts();
  const filtered = filtersActive();
  $('#tabs').replaceChildren(...TABS.map((t) => {
    const sel = state.filters.tab === t.id;
    return h('button', {
      type: 'button', role: 'tab', id: `tab-${t.id}`, class: 'tab',
      'aria-selected': sel ? 'true' : 'false', 'aria-controls': 'panel', tabindex: sel ? '0' : '-1',
      title: filtered && t.id !== 'done' ? 'Count with your current filters' : null,
      dataset: { focus: `tab:${t.id}` }, onclick: () => setTab(t.id), onkeydown: tabKeys,
    }, t.label, h('span', { class: 'tab-count' }, String(c[t.id])));
  }));
  $('#panel').setAttribute('aria-labelledby', `tab-${state.filters.tab}`);
}
function tabKeys(e) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
  e.preventDefault();
  const i = TABS.findIndex((t) => t.id === state.filters.tab);
  const n = e.key === 'Home' ? 0 : e.key === 'End' ? TABS.length - 1
    : (i + (e.key === 'ArrowRight' ? 1 : -1) + TABS.length) % TABS.length;
  setTab(TABS[n].id);
  $(`#tab-${TABS[n].id}`)?.focus();
}
function setTab(id) {
  state.filters.tab = id;
  state.page = 1;
  saveFilters();
  render();
}

function selectedWritable() {
  return [...state.selected].filter((id) => {
    const l = state.leads.get(id);
    return l && !state.done[id] && canWrite(l);
  });
}

function renderBulk() {
  const el = $('#bulk-controls');
  const tab = state.filters.tab;
  if (tab === 'done') {
    el.replaceChildren(...(Object.keys(state.done).length
      ? [h('button', { type: 'button', class: 'btn btn-ghost btn-sm', dataset: { focus: 'clear-done' }, onclick: clearDone }, 'Clear Done list')]
      : []));
    return;
  }
  const n = selectedWritable().length;
  const items = [
    h('button', {
      type: 'button', class: `btn btn-sm ${state.bulkMode ? 'btn-secondary' : 'btn-ghost'}`,
      'aria-pressed': String(state.bulkMode), dataset: { focus: 'bulk-toggle' },
      onclick: () => { state.bulkMode = !state.bulkMode; if (!state.bulkMode) state.selected.clear(); render(); },
    }, state.bulkMode ? 'Exit bulk mode' : 'Bulk select'),
  ];
  if (state.bulkMode) {
    items.push(
      h('button', { type: 'button', class: 'btn btn-ghost btn-sm', dataset: { focus: 'bulk-high' }, onclick: selectHighConfidence },
        `Select high-confidence (≥${CONFIG.HIGH_CONFIDENCE.toFixed(2)})`),
      n ? h('button', { type: 'button', class: 'btn btn-ghost btn-sm', dataset: { focus: 'bulk-clear' }, onclick: () => { state.selected.clear(); render(); } }, 'Clear selection') : null,
      h('button', { type: 'button', class: 'btn btn-primary btn-sm', disabled: n === 0, dataset: { focus: 'bulk-write' }, onclick: runBulkWrite },
        icon('check', 16), `Write selected (${n})`),
    );
  }
  el.replaceChildren(...items.filter(Boolean));
}

function paginate(arr) {
  const pages = Math.max(1, Math.ceil(arr.length / CONFIG.PAGE_SIZE));
  state.page = Math.min(Math.max(1, state.page), pages);
  const start = (state.page - 1) * CONFIG.PAGE_SIZE;
  return arr.slice(start, start + CONFIG.PAGE_SIZE);
}

function renderList() {
  const list = $('#list');
  if (!state.loaded) {
    list.setAttribute('aria-busy', 'true');
    list.replaceChildren(...Array.from({ length: 6 }, skeletonCard));
    $('#pager').replaceChildren();
    return;
  }
  list.removeAttribute('aria-busy');

  if (state.filters.tab === 'done') {
    const entries = Object.entries(state.done).sort((a, b) => b[1].at - a[1].at);
    state.lastTotal = entries.length;
    if (!entries.length) {
      list.replaceChildren(emptyState('Nothing done yet', 'Leads you write or move show up here for 7 days on this browser.'));
      $('#pager').replaceChildren();
      return;
    }
    list.replaceChildren(...paginate(entries).map(renderDoneCard));
    renderPager(entries.length);
    return;
  }

  const arr = visibleLeads();
  state.lastTotal = arr.length;
  if (!arr.length) {
    list.replaceChildren(emptyFor());
    $('#pager').replaceChildren();
    return;
  }
  list.replaceChildren(...paginate(arr).map(renderCard));
  renderPager(arr.length);
}

function renderPager(total) {
  const pages = Math.ceil(total / CONFIG.PAGE_SIZE);
  const el = $('#pager');
  if (pages <= 1) {
    el.replaceChildren(h('p', { class: 'muted small' }, `${total} lead${total === 1 ? '' : 's'}`));
    return;
  }
  el.replaceChildren(
    h('button', { type: 'button', class: 'btn btn-ghost btn-sm', disabled: state.page <= 1, dataset: { focus: 'pg-prev' }, onclick: () => goPage(state.page - 1) }, '← Previous'),
    h('span', { class: 'small' }, `Page ${state.page} of ${pages} · ${total} leads`),
    h('button', { type: 'button', class: 'btn btn-ghost btn-sm', disabled: state.page >= pages, dataset: { focus: 'pg-next' }, onclick: () => goPage(state.page + 1) }, 'Next →'),
  );
}
function goPage(p) {
  state.page = p;
  render();
  window.scrollTo({ top: Math.max(0, $('#tabs').getBoundingClientRect().top + window.scrollY - 80), behavior: reducedMotion() ? 'auto' : 'smooth' });
}

function emptyState(title, text, action) {
  return h('div', { class: 'empty' },
    h('div', { class: 'empty-icon' }, icon('inbox', 22)),
    h('h3', null, title),
    text ? h('p', null, text) : null,
    action || null);
}
function emptyFor() {
  if (filtersActive()) {
    return emptyState('No leads match these filters', 'Try widening the search or clearing filters.',
      h('button', { type: 'button', class: 'btn btn-secondary btn-sm', onclick: clearFilters }, 'Clear filters'));
  }
  if (state.filters.tab === 'review') return emptyState('Inbox zero: no leads awaiting qualification', `Every ${CONFIG.PROGRAM_SCOPE} lead in SuperLeap has a Lead Category.`);
  return emptyState('Nothing needs attention', 'Failed qualifications and failed writes show up here.');
}

function skeletonCard() {
  return h('div', { class: 'card card-skeleton', 'aria-hidden': 'true' },
    h('div', null, h('div', { class: 'sk sk-title' }), h('div', { class: 'sk sk-meta' })),
    h('div', { class: 'sk sk-banner' }),
    h('div', { class: 'sk sk-control' }),
    h('div', { class: 'sk-row' }, h('div', { class: 'sk sk-control' }), h('div', { class: 'sk sk-control' })),
    h('div', { class: 'sk sk-control' }),
    h('div', { class: 'sk-foot' }, h('div', { class: 'sk sk-btn' }), h('div', { class: 'sk sk-tick' })));
}

/* ---------- small components ---------- */
function categoryBadge(c) {
  const cls = { High: 'cat-high', Medium: 'cat-medium', 'Lower Medium': 'cat-lower-medium', Low: 'cat-low', Forge: 'cat-forge' }[c] || 'cat-low';
  return h('span', { class: `badge ${cls}` }, c);
}
function noteBadge(n) {
  return h('span', { class: `badge ${n === 'Forge' ? 'cat-forge' : 'badge-note'}`, title: n }, truncate(n, 28));
}
function matBadge(code) {
  return code
    ? h('span', { class: `badge ${MAT_CLASS[code] || 'badge-note'}`, title: `MAT funnel: ${code}` }, code)
    : h('span', { class: 'muted' }, '—');
}
function statusChip(st, at) {
  const info = STATUS[st];
  const label = st === 'synced' && at ? `Synced ${fmtClock(at)}` : info.label;
  return h('span', { class: `chip chip-${info.tone}` },
    info.icon === 'spinner' ? h('span', { class: 'spinner spinner-xs', 'aria-hidden': 'true' }) : icon(info.icon, 14),
    h('span', null, label));
}
function alertBox(tone, title, text, action) {
  return h('div', { class: `alert alert-${tone}`, role: tone === 'danger' ? 'alert' : null },
    h('strong', null, icon(tone === 'purple' ? 'diamond' : 'alert', 14), title),
    text ? h('p', null, text) : null, action || null);
}
function banner(text, spinning = false) {
  return h('p', { class: 'banner banner-info' },
    spinning ? h('span', { class: 'spinner spinner-sm', 'aria-hidden': 'true' }) : icon('info', 16),
    h('span', null, text));
}
function field({ label, forId, control, hint, full = false, message = '', tone = 'warn', msgId = null }) {
  return h('div', { class: `field${full ? ' full' : ''}` },
    h('div', { class: 'field-label' },
      forId ? h('label', { for: forId }, label) : h('span', null, label),
      hint ? h('span', { class: 'field-hint' }, hint) : null),
    control,
    (message || msgId) ? h('p', { class: `field-msg${message ? ` is-${tone}` : ''}`, id: msgId }, message) : null);
}
function selectEl({ id, options, value, placeholder, disabled, focus, cls = '', required, onChange, label, describedBy }) {
  return h('select', {
    id, class: `select ${cls}`.trim(), disabled: !!disabled, required: !!required,
    'aria-invalid': cls.includes('is-required') || cls.includes('is-invalid') ? 'true' : null,
    'aria-label': label || null, 'aria-describedby': describedBy || null, dataset: focus ? { focus } : null,
    onchange: (e) => onChange(e.target.value), value: value ?? '',
  },
  placeholder !== undefined ? h('option', { value: '' }, placeholder) : null,
  options.map((o) => h('option', { value: o }, o)));
}
function iconButton({ name, label, tip, onClick, focus, size = 14, cls = '' }) {
  return h('button', {
    type: 'button', class: `icon-btn has-tip ${cls}`.trim(), 'aria-label': label, title: tip, 'data-tip': tip,
    dataset: focus ? { focus } : null, onclick: onClick,
  }, icon(name, size));
}
function gauge(score) {
  if (score == null) {
    return h('div', { class: 'gauge-wrap' }, h('div', { class: 'gauge gauge-empty', 'aria-hidden': 'true' }), h('span', { class: 'gauge-label' }, 'Not scored yet'));
  }
  const b = band(score);
  const label = { low: 'Review carefully', mid: 'Moderate', high: 'Confident' }[b];
  const fill = h('div', { class: 'gauge-fill' });
  fill.style.width = `${Math.round(score * 100)}%`;
  return h('div', { class: `gauge-wrap band-${b}`, title: label },
    h('div', { class: 'gauge', role: 'meter', 'aria-valuemin': '0', 'aria-valuemax': '1', 'aria-valuenow': score.toFixed(2), 'aria-label': `Confidence ${score.toFixed(2)}, ${label}` }, fill),
    h('span', { class: 'gauge-num' }, score.toFixed(2)),
    b === 'low' ? icon('alert', 14) : null);
}
// Readable LinkedIn label: decoded, no protocol or trailing slash, truncated in the middle. The href stays untouched.
function prettyLinkedIn(u) {
  let s = u.href;
  try { s = decodeURIComponent(s); } catch { /* keep encoded */ }
  s = s.replace(/^https?:\/\/(www\.)?/i, '').split(/[?#]/)[0].replace(/\/+$/, '').trim();
  return middleTruncate(s, 42);
}
function linkedinLink(url, id) {
  if (!url) return h('span', { class: 'muted' }, 'No LinkedIn URL');
  let u;
  try { u = new URL(url); } catch { return h('span', { class: 'muted', title: url }, 'Invalid URL: ', truncate(url, 40)); }
  if (!/^https?:$/.test(u.protocol) || !/(^|\.)linkedin\.com$/i.test(u.hostname)) {
    return h('span', { class: 'muted', title: url }, 'Not a LinkedIn URL: ', truncate(url, 40));
  }
  return h('a', { href: u.href, target: '_blank', rel: 'noopener noreferrer', class: 'link li-link', title: u.href, dataset: { focus: `li:${id}` } },
    h('span', null, prettyLinkedIn(u)), icon('external', 14), h('span', { class: 'sr-only' }, ' (opens in a new tab)'));
}
function emailContent(email, id) {
  if (!email) return h('span', { class: 'muted' }, 'No email');
  return h('div', { class: 'email-row' },
    EMAIL_RE.test(email)
      ? h('a', { href: `mailto:${email}`, class: 'link email', title: email, dataset: { focus: `mail:${id}` } }, email)
      : h('span', { class: 'email', title: email }, email),
    iconButton({ name: 'copy', label: `Copy email ${email}`, tip: 'Copy email', focus: `copy:${id}`, onClick: (e) => copyText(email, e.currentTarget) }));
}
async function copyText(text, btn) {
  let ok = false;
  try { await navigator.clipboard.writeText(text); ok = true; } catch {
    const ta = h('textarea', { class: 'sr-only', readonly: true });
    ta.value = text;
    document.body.append(ta);
    ta.select();
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
  }
  if (!ok) { toast('Copy failed. Select the text and copy it manually.', 'error'); return; }
  if (btn) {
    const prevTip = btn.getAttribute('data-tip') || 'Copy';
    btn.setAttribute('data-tip', 'Copied');
    btn.classList.add('is-copied');
    btn.replaceChildren(icon('check', 14));
    setTimeout(() => {
      if (!btn.isConnected) return;
      btn.setAttribute('data-tip', prevTip);
      btn.classList.remove('is-copied');
      btn.replaceChildren(icon('copy', 14));
    }, 1500);
  }
}
// AI note → read-only badge. No AI note → picklist of the standard notes.
function notesControl(l, s, v, busy) {
  const ai = l.qualificationNotes;
  const cur = l.current.qualification_notes;
  if (ai) return h('div', { class: 'static-row' }, noteBadge(ai), h('span', { class: 'hint' }, 'Set by AI'));
  if (cur && !NOTES.includes(cur)) return h('div', { class: 'static-row' }, noteBadge(cur), h('span', { class: 'hint' }, 'From SuperLeap'));
  return selectEl({ id: `qn-${s}`, options: NOTES, value: v.qualification_notes, placeholder: 'Add note (optional)', disabled: busy, focus: `qn:${l.leadId}`, onChange: (val) => setField(l.leadId, 'qualification_notes', val) });
}
// The icon-only tick that writes the card to SuperLeap.
function writeButton(l, st, s) {
  const id = l.leadId;
  const busy = state.inflight.has(id);
  const flash = state.flash.has(id);
  const failed = st === 'write_failed';
  const blocker = writeBlocker(l);
  let cls = 'tick-btn has-tip';
  let content = icon('check', 20);
  let tip = CONFIG.DRY_RUN ? 'Write to Test sheet (dry run)' : 'Write to SuperLeap';
  let disabled = false;
  if (flash) { cls += ' is-success'; tip = 'Written to SuperLeap'; disabled = true; }
  else if (busy) { cls += ' is-busy'; content = h('span', { class: 'spinner', 'aria-hidden': 'true' }); tip = 'Writing…'; disabled = true; }
  else if (blocker) { tip = blocker; disabled = true; }
  else if (failed) { cls += ' is-error'; content = icon('bang', 20); tip = 'Write failed. Click to retry'; }
  return [
    h('button', {
      type: 'button', class: cls, 'aria-label': 'Write to SuperLeap', 'aria-describedby': `wb-${s}`,
      'aria-disabled': disabled ? 'true' : null, title: tip, 'data-tip': tip,
      dataset: { focus: `write:${id}` }, onclick: () => onWriteClick(id),
    }, content),
    h('span', { id: `wb-${s}`, class: 'sr-only' }, tip),
  ];
}

/* ---------- Lead card ---------- */
function renderCard(l) {
  const id = l.leadId;
  const s = sid(id);
  const st = cardState(l);
  const busy = state.inflight.has(id);
  const o = opts();
  const v = values(l);
  const card = h('article', {
    class: `card${busy ? ' is-busy' : ''}${state.selected.has(id) ? ' is-selected' : ''}${state.flash.has(id) ? ' is-flash' : ''}`,
    tabindex: '0', 'aria-labelledby': `n-${s}`, 'aria-busy': busy ? 'true' : null,
    dataset: { lead: id, focus: `card:${id}` },
  });

  // Header: name, meta line (program · ID + copy + open), status chip
  const selectable = state.bulkMode && canWrite(l);
  card.append(h('header', { class: 'card-head' },
    state.bulkMode
      ? h('input', {
        type: 'checkbox', class: 'card-check', 'aria-label': `Select ${l.name}`,
        checked: state.selected.has(id), disabled: !selectable,
        title: selectable ? null : (writeBlocker(l) || 'Not available'), dataset: { focus: `sel:${id}` },
        onchange: (e) => { if (e.target.checked) state.selected.add(id); else state.selected.delete(id); render(); },
      })
      : null,
    h('div', { class: 'card-title' },
      h('h3', { id: `n-${s}`, title: l.name }, l.name),
      h('div', { class: 'card-meta' },
        h('span', null, l.program || 'No program'),
        h('span', { 'aria-hidden': 'true' }, '·'),
        h('span', null, 'ID'),
        h('code', { title: id }, id),
        iconButton({ name: 'copy', label: `Copy lead ID ${id}`, tip: 'Copy ID', focus: `copyid:${id}`, cls: 'tip-left', onClick: (e) => copyText(id, e.currentTarget) }),
        h('a', { href: recordUrl(id), target: '_blank', rel: 'noopener noreferrer', class: 'icon-link has-tip tip-left', 'data-tip': 'Open in SuperLeap', title: 'Open in SuperLeap', 'aria-label': `Open ${l.name} in SuperLeap (new tab)` }, icon('external', 14)))),
    statusChip(st, state.flash.get(id))));

  // Created date + MAT funnel
  card.append(h('div', { class: 'card-facts' },
    h('span', { class: 'fact', title: l.createdAt ? new Date(l.createdAt).toLocaleString('en-IN') : 'Unknown' },
      icon('calendar', 14), 'Created ',
      l.createdAt ? h('strong', null, fmtDate(l.createdAt)) : h('strong', null, '—'),
      l.createdAt ? ` · ${daysAgo(l.createdAt)}` : null),
    h('span', { class: 'fact' }, icon('funnel', 14), 'MAT funnel ', matBadge(l.matFunnel))));

  // Banners and alerts
  if (l.status === 'queued' && st !== 'synced') card.append(banner('AI hasn’t run yet. Fill the fields yourself, or wait for AI values.'));
  if (l.status === 'processing' && st !== 'synced') card.append(banner('AI is qualifying this lead now. Values will appear automatically.', true));
  if (st === 'failed') {
    card.append(alertBox('warn', 'Automation failed', l.error || 'No reason was recorded.',
      h('button', { type: 'button', class: 'btn btn-outline btn-sm', disabled: busy, dataset: { focus: `retry:${id}` }, onclick: () => doRetry(id) },
        busy ? 'Retrying…' : 'Retry qualification')));
  }
  if (st === 'no_linkedin') card.append(alertBox('warn', 'No LinkedIn URL', 'The automation can’t run without one. Fill the fields yourself.'));
  if (isForge(l)) card.append(alertBox('purple', 'Forge: choose category manually', 'The AI left the category empty for this 2025–2027 graduate.'));
  if (st === 'write_failed') card.append(alertBox('danger', 'Write to SuperLeap failed', `${state.writeErrors.get(id)} Click the button again to retry.`));
  if (l.linkedinUrl && state.dupUrls.has(normUrl(l.linkedinUrl))) {
    card.append(h('p', { class: 'note-inline' }, icon('info', 14), 'Another lead in this queue has the same LinkedIn URL.'));
  }

  // Fields
  const catMissing = !o.categories.includes(v.lead_category);
  const yearRaw = yearInput(l);
  const yProb = yearProblem(yearRaw);
  const yearMissing = REQUIRED.has('year_of_ug_graduation') && !v.year_of_ug_graduation;
  const outMissing = REQUIRED.has('outcomes_category') && !o.outcomes.includes(v.outcomes_category);
  const yearHint = l.aiUgYear ? `AI: ${l.aiUgYear}`
    : (l.current.year_of_ug_graduation && !/^\d{4}$/.test(l.current.year_of_ug_graduation)) ? `SuperLeap: ${l.current.year_of_ug_graduation}`
      : (REQUIRED.has('year_of_ug_graduation') ? '' : 'Optional');
  const catHint = l.aiCategory ? h('span', null, 'AI: ', categoryBadge(l.aiCategory)) : isForge(l) ? 'AI: Forge' : 'AI: none';
  const reasoningOn = !!l.reasoning;

  card.append(h('div', { class: 'fields' },
    // Row 1: Lead category (badge inside the select)
    field({
      label: 'Lead category', forId: `cat-${s}`, full: true, hint: catHint,
      message: catMissing ? 'Required' : '',
      control: h('div', { class: `select-wrap${v.lead_category ? ' has-badge' : ''}` },
        selectEl({ id: `cat-${s}`, options: o.categories, value: v.lead_category, placeholder: 'Select category', disabled: busy, focus: `cat:${id}`, cls: catMissing ? 'is-required' : '', required: true, onChange: (val) => setField(id, 'lead_category', val) }),
        v.lead_category ? h('span', { class: 'select-badge' }, categoryBadge(v.lead_category)) : null),
    }),
    // Row 2: Year | Confidence
    field({
      label: 'Year of UG graduation', forId: `yr-${s}`, hint: yearHint, msgId: `yrmsg-${s}`,
      message: yProb || (yearMissing ? 'Required' : ''), tone: yProb ? 'error' : 'warn',
      control: h('input', {
        id: `yr-${s}`, class: `input${yProb ? ' is-invalid' : yearMissing ? ' is-required' : ''}`,
        type: 'text', inputmode: 'numeric', pattern: '[0-9]*', maxlength: '4', placeholder: 'e.g. 2024', autocomplete: 'off',
        value: yearRaw, disabled: busy, 'aria-invalid': (yProb || yearMissing) ? 'true' : null, 'aria-describedby': `yrmsg-${s}`,
        dataset: { focus: `yr:${id}` },
        oninput: (e) => {
          const clean = e.target.value.replace(/\D/g, '').slice(0, 4);
          if (clean !== e.target.value) e.target.value = clean;
          const ed = ensureEdit(id);
          ed.year_input = clean;
          ed.updatedAt = Date.now();
          saveEdits();
          rerenderCard(id);
        },
      }),
    }),
    field({ label: 'Confidence', control: gauge(l.confidenceScore) }),
    // Row 3: Outcomes
    field({
      label: 'Outcomes category', forId: `oc-${s}`, full: true,
      hint: l.current.outcomes_category ? `SuperLeap: ${l.current.outcomes_category}` : (REQUIRED.has('outcomes_category') ? '' : 'Optional'),
      message: outMissing ? 'Required' : '',
      control: selectEl({ id: `oc-${s}`, options: o.outcomes, value: v.outcomes_category, placeholder: 'Select outcome', disabled: busy, focus: `oc:${id}`, cls: outMissing ? 'is-required' : '', required: REQUIRED.has('outcomes_category'), onChange: (val) => setField(id, 'outcomes_category', val) }),
    }),
    // Row 4: Qualification note | Reasoning
    field({ label: 'Qualification note', forId: (l.qualificationNotes || (l.current.qualification_notes && !NOTES.includes(l.current.qualification_notes))) ? null : `qn-${s}`, control: notesControl(l, s, v, busy) }),
    field({
      label: 'Reasoning',
      control: h('div', { class: 'static-row' },
        h('button', {
          type: 'button', class: `btn btn-secondary btn-sm${reasoningOn ? '' : ' has-tip tip-left'}`,
          'aria-disabled': reasoningOn ? null : 'true', title: reasoningOn ? null : 'Available after AI runs',
          'data-tip': reasoningOn ? null : 'Available after AI runs', dataset: { focus: `rsn:${id}` },
          onclick: () => { if (reasoningOn) openReasoning(id); },
        }, icon('fileText', 14), 'Reasoning')),
    }),
    // Row 5: Email
    field({ label: 'Email', full: true, control: h('div', { class: 'field-static' }, emailContent(l.email, id)) }),
    // Row 6: LinkedIn
    field({ label: 'LinkedIn', full: true, control: h('div', { class: 'field-static' }, linkedinLink(l.linkedinUrl, id)) }),
  ));

  // Footer: Mark reviewed · Move to… · tick
  const reviewed = !!state.edits[id]?.reviewed;
  card.append(h('footer', { class: 'card-foot' },
    h('button', { type: 'button', class: 'btn btn-outline btn-sm', disabled: busy, 'aria-pressed': reviewed ? 'true' : 'false', dataset: { focus: `rev:${id}` }, onclick: () => toggleReviewed(id) },
      reviewed ? icon('check', 14) : null, reviewed ? 'Reviewed' : 'Mark reviewed'),
    h('button', { type: 'button', class: 'btn btn-ghost btn-sm', disabled: busy || state.flash.has(id), dataset: { focus: `mv:${id}` }, onclick: () => openMoveDialog(id) },
      'Move to…', icon('chevronDown', 14)),
    h('span', { class: 'spacer' }),
    writeButton(l, st, s)));
  return card;
}

function renderDoneCard([id, d]) {
  const moved = d.kind === 'moved';
  return h('article', { class: `card card-done${moved ? ' is-moved' : ''}`, tabindex: '0', dataset: { lead: id, focus: `card:${id}` } },
    h('span', { class: 'ribbon', 'aria-hidden': 'true' }, icon(moved ? 'arrowRight' : 'check', 14)),
    h('header', { class: 'card-head' },
      h('div', { class: 'card-title' },
        h('h3', { title: d.name || id }, d.name || id),
        h('div', { class: 'card-meta' }, h('span', null, 'ID'), h('code', { title: id }, id),
          h('a', { href: recordUrl(id), target: '_blank', rel: 'noopener noreferrer', class: 'icon-link has-tip tip-left', 'data-tip': 'Open in SuperLeap', title: 'Open in SuperLeap', 'aria-label': 'Open in SuperLeap (new tab)' }, icon('external', 14)))),
      h('span', { class: `chip ${moved ? 'chip-info' : 'chip-ok'}` }, icon(moved ? 'arrowRight' : 'check', 14), h('span', null, moved ? `Moved to ${d.to}` : 'Synced'))),
    h('p', { class: 'done-meta' }, `${moved ? 'Moved' : 'Written'} ${fmtTime(d.at)}`, d.dryRun ? h('span', { class: 'badge badge-dry' }, 'Dry run: Test sheet') : null),
    d.values ? h('dl', { class: 'done-values' }, Object.entries(d.values).map(([f, val]) => [h('dt', null, FIELD_LABEL[f] || f), h('dd', null, val)])) : null);
}

/* ================================================================== */
/* Actions                                                             */
/* ================================================================== */
function setField(id, f, val) {
  const e = ensureEdit(id);
  e[f] = val;
  e.updatedAt = Date.now();
  state.writeErrors.delete(id);
  saveEdits();
  render();
}

function toggleReviewed(id) {
  const l = state.leads.get(id);
  if (!l) return;
  const e = ensureEdit(id);
  if (e.reviewed) {
    e.reviewed = false;
    toast(`${l.name}: review flag removed`, 'info');
  } else {
    Object.assign(e, values(l), { reviewed: true });
    toast(`${l.name}: saved on this browser. Nothing was sent to SuperLeap.`, 'success');
  }
  e.updatedAt = Date.now();
  saveEdits();
  render();
}

function openReasoning(id) {
  const l = state.leads.get(id);
  if (!l || !l.reasoning) return;
  const bullets = l.reasoning.split(/\s*•\s*/).map((x) => x.trim()).filter(Boolean).slice(0, 300);
  openModal({
    title: `Reasoning · ${l.name}`,
    wide: true,
    body: [
      h('div', { class: 'reasoning-meta' },
        l.aiCategory ? categoryBadge(l.aiCategory) : isForge(l) ? categoryBadge('Forge') : null,
        l.qualificationNotes ? noteBadge(l.qualificationNotes) : null,
        l.confidenceScore != null ? h('span', null, `Confidence ${l.confidenceScore.toFixed(2)}`) : null,
        l.aiUgYear ? h('span', null, `UG year ${l.aiUgYear}`) : null),
      bullets.length
        ? h('ul', { class: 'reasoning' }, bullets.map((b) => h('li', null, b)))
        : h('p', { class: 'muted' }, 'No reasoning was recorded for this lead.'),
    ],
    actions: [{ label: 'Close', autofocus: true }],
  });
}

// Instant write: no confirmation step. Disabled states just do nothing (the tooltip explains why).
function onWriteClick(id) {
  const l = state.leads.get(id);
  if (!l || !canWrite(l)) return;
  doWrite(id);
}

async function doWrite(id, { quiet = false } = {}) {
  const l = state.leads.get(id);
  if (!l) return { ok: false, error: 'Lead no longer in the queue.' };
  if (state.inflight.has(id) || state.flash.has(id)) return { ok: false, error: 'Already in progress.' };
  const blocker = writeBlocker(l);
  if (blocker) return { ok: false, error: blocker };
  const ch = changes(l);
  if (Object.values(ch).some((x) => !x || !String(x).trim())) return { ok: false, error: 'Refusing to write a blank value.' };

  const requestId = requestIdFor(id, ch);
  const before = {};
  for (const f of Object.keys(ch)) before[f] = l.current[f] || '';

  state.inflight.add(id);
  render();
  try {
    const res = await api.writeback({ leadId: id, requestId, changes: ch, before, dryRun: CONFIG.DRY_RUN });
    const wasDry = typeof res?.dryRun === 'boolean' ? res.dryRun : CONFIG.DRY_RUN;
    const entry = { kind: 'synced', at: Date.now(), name: l.name, program: l.program, values: ch, dryRun: wasDry };
    state.writeErrors.delete(id);
    state.pendingRequest.delete(id);
    state.selected.delete(id);
    const finish = () => {
      state.flash.delete(id);
      delete state.edits[id];
      state.done[id] = entry;
      saveDone();
      saveEdits();
      render();
    };
    if (quiet) finish();
    else {
      state.flash.set(id, entry.at);
      setTimeout(finish, SUCCESS_FLASH_MS);
      toast(wasDry ? `Written to Test sheet (dry run): ${l.name}` : `Written to SuperLeap: ${l.name}`, 'success');
    }
    return { ok: true };
  } catch (err) {
    const msg = errorMessage(err);
    if (err?.kind !== 'unauthorized') state.writeErrors.set(id, msg);
    if (!quiet && err?.kind !== 'unauthorized') toast(`Write failed for ${l.name}: ${msg}`, 'error');
    return { ok: false, error: msg, unauthorized: err?.kind === 'unauthorized' };
  } finally {
    state.inflight.delete(id);
    render();
  }
}

// Move keeps its confirmation: choose a program, then confirm.
function openMoveDialog(id) {
  const l = state.leads.get(id);
  if (!l) return;
  const from = l.program || '(no program)';
  let target = '';
  const msg = h('p', null, 'Choose where this lead should go.');
  const sel = selectEl({
    id: 'move-target', options: opts().programs.filter((p) => p !== l.program), value: '', placeholder: 'Select program',
    onChange: (val) => {
      target = val;
      msg.textContent = val ? `Move ${l.name} from ${from} to ${val}?` : 'Choose where this lead should go.';
      m.setActions(actions());
    },
  });
  sel.dataset.autofocus = '1';
  const actions = () => [
    { label: 'Cancel' },
    { label: target ? `Move to ${target}` : 'Move', variant: 'primary', disabled: !target,
      onClick: async (mm) => { mm.setBusy(true); await doMove(id, target); mm.close(); } },
  ];
  const m = openModal({
    title: 'Move lead to another program',
    body: [
      CONFIG.DRY_RUN ? h('p', { class: 'notice notice-dry' }, 'Dry run: this goes to the Test sheet, not SuperLeap.') : null,
      h('div', { class: 'modal-field' }, h('label', { for: 'move-target' }, 'Program'), sel),
      msg,
      h('p', { class: 'muted small' }, `Program Name changes and Transferred From is set to ${from}. The lead leaves this queue.`),
    ],
    actions: actions(),
  });
}

async function doMove(id, to) {
  const l = state.leads.get(id);
  if (!l || state.inflight.has(id)) return;
  state.inflight.add(id);
  render();
  try {
    const res = await api.move({ leadId: id, requestId: newRequestId(), fromProgram: l.program, toProgram: to, dryRun: CONFIG.DRY_RUN });
    const wasDry = typeof res?.dryRun === 'boolean' ? res.dryRun : CONFIG.DRY_RUN;
    state.done[id] = { kind: 'moved', at: Date.now(), name: l.name, program: l.program, to, dryRun: wasDry };
    delete state.edits[id];
    state.writeErrors.delete(id);
    state.selected.delete(id);
    saveDone();
    saveEdits();
    toast(`Moved ${l.name} to ${to}${wasDry ? ' (dry run)' : ''}`, 'success');
  } catch (err) {
    if (err?.kind !== 'unauthorized') toast(`Move failed for ${l.name}: ${errorMessage(err)}`, 'error');
  } finally {
    state.inflight.delete(id);
    render();
  }
}

async function doRetry(id) {
  const l = state.leads.get(id);
  if (!l || state.inflight.has(id)) return;
  state.inflight.add(id);
  render();
  try {
    await api.retry({ leadId: id, linkedinUrl: l.linkedinUrl, requestId: newRequestId() });
    l.status = 'queued';
    l.error = '';
    toast(`${l.name} queued for re-qualification.`, 'success');
  } catch (err) {
    if (err?.kind !== 'unauthorized') toast(`Retry failed for ${l.name}: ${errorMessage(err)}`, 'error');
  } finally {
    state.inflight.delete(id);
    render();
    schedulePoll();
  }
}

function selectHighConfidence() {
  const candidates = activeLeads().filter((l) => TAB_OF[cardState(l)] === state.filters.tab && matches(l)
    && l.confidenceScore != null && l.confidenceScore >= CONFIG.HIGH_CONFIDENCE);
  let added = 0;
  let skipped = 0;
  for (const l of candidates) {
    if (canWrite(l)) { state.selected.add(l.leadId); added++; } else skipped++;
  }
  render();
  if (!candidates.length) toast(`No leads here with confidence ≥ ${CONFIG.HIGH_CONFIDENCE.toFixed(2)}.`, 'info');
  else toast(`Selected ${added} lead${added === 1 ? '' : 's'}${skipped ? `. ${skipped} skipped: a required field is still empty.` : '.'}`, added ? 'success' : 'info');
}

// Bulk: starts immediately (no summary confirm). Shows progress and a result per lead.
function runBulkWrite() {
  const ids = selectedWritable();
  if (!ids.length) return;
  const list = h('ol', { class: 'bulk-list' }, ids.map((id) => {
    const l = state.leads.get(id);
    const v = values(l);
    const summary = [v.lead_category, v.qualification_notes, v.year_of_ug_graduation, v.outcomes_category].filter(Boolean).join(' · ');
    return h('li', { dataset: { bulk: id } },
      h('span', { class: 'bulk-name' }, l.name),
      h('span', { class: 'muted small' }, ` ${summary}`),
      h('span', { class: 'bulk-result' }, ' … waiting'));
  }));
  const progress = h('progress', { max: String(ids.length), value: '0', 'aria-label': 'Bulk write progress' });
  const status = h('p', { class: 'small', role: 'status' }, `Writing ${ids.length} lead${ids.length === 1 ? '' : 's'} to ${CONFIG.DRY_RUN ? 'the Test sheet' : 'SuperLeap'}…`);
  let stop = false;
  const m = openModal({
    title: `Writing ${ids.length} lead${ids.length === 1 ? '' : 's'}`,
    wide: true,
    dismissible: false,
    body: [status, progress, list],
    actions: [{ label: 'Stop after current', onClick: (c) => { stop = true; c.setActions([{ label: 'Stopping…', disabled: true }]); } }],
  });
  (async () => {
    let ok = 0;
    let fail = 0;
    let done = 0;
    for (const id of ids) {
      if (stop) break;
      const li = list.querySelector(`[data-bulk="${CSS.escape(id)}"]`);
      const res = li?.querySelector('.bulk-result');
      if (res) res.textContent = ' … writing';
      const r = await doWrite(id, { quiet: true });
      done++;
      if (r.ok) { ok++; if (res) res.textContent = ' ✓ Synced'; li?.classList.add('ok'); }
      else { fail++; if (res) res.textContent = ` ✕ ${r.error}`; li?.classList.add('fail'); }
      progress.value = done;
      status.textContent = `${done} of ${ids.length} processed · ${ok} succeeded · ${fail} failed`;
      if (r.unauthorized) break;
    }
    if (activeModal === m) {
      m.setDismissible(true);
      m.setActions([{ label: 'Close', variant: 'primary', autofocus: true }]);
      m.dialog.querySelector('.modal-foot button')?.focus();
    }
    toast(`Bulk write finished: ${ok} succeeded, ${fail} failed${stop ? ' (stopped early)' : ''}.`, fail ? 'error' : 'success');
  })();
}

function clearDone() {
  state.done = {};
  saveDone();
  render();
  toast('Done list cleared on this browser.', 'info');
}
function clearFilters() {
  state.filters = { ...DEFAULT_FILTERS, tab: state.filters.tab, sort: state.filters.sort };
  state.page = 1;
  saveFilters();
  syncToolbar();
  render();
}
function setFilter(key, val) {
  state.filters[key] = val;
  state.page = 1;
  saveFilters();
  render();
}

/* ================================================================== */
/* Data loading + polling                                              */
/* ================================================================== */
function needsPolling() {
  return activeLeads().some((l) => aiPending(l));
}
function schedulePoll() {
  clearTimeout(state.pollTimer);
  if (document.hidden || !needsPolling() || $('#app').hidden) return;
  const wait = Math.max(CONFIG.POLL_INTERVAL_MS, state.backoffUntil - Date.now());
  state.pollTimer = setTimeout(() => refresh({ silent: true }), wait);
}

async function refresh({ silent = false } = {}) {
  if (state.loading) return;
  if (Date.now() < state.backoffUntil) {
    if (!silent) toast(`Rate limited. Try again in ${Math.ceil((state.backoffUntil - Date.now()) / 1000)}s.`, 'error');
    schedulePoll();
    return;
  }
  state.loading = true;
  renderMetaLine();
  try {
    const raw = await api.leads({ program: CONFIG.PROGRAM_SCOPE });
    const next = new Map();
    const urlCount = new Map();
    let dupes = 0;
    for (const r of Array.isArray(raw) ? raw : []) {
      const l = normalizeLead(r);
      if (!l) continue;
      if (CONFIG.PROGRAM_SCOPE && l.program && l.program !== CONFIG.PROGRAM_SCOPE) continue;
      if (next.has(l.leadId)) { dupes++; continue; }
      next.set(l.leadId, l);
      if (l.linkedinUrl) urlCount.set(normUrl(l.linkedinUrl), (urlCount.get(normUrl(l.linkedinUrl)) || 0) + 1);
    }
    // Keep a card that is mid-success on screen until it moves to Done.
    for (const id of state.flash.keys()) if (!next.has(id) && state.leads.has(id)) next.set(id, state.leads.get(id));
    state.leads = next;
    state.dupUrls = new Set([...urlCount].filter(([, n]) => n > 1).map(([u]) => u));
    for (const id of [...state.selected]) if (!next.has(id)) state.selected.delete(id);
    for (const id of [...state.writeErrors.keys()]) if (!next.has(id)) state.writeErrors.delete(id);
    state.loaded = true;
    state.lastUpdated = new Date();
    if (dupes && !silent) toast(`${dupes} duplicate lead row${dupes === 1 ? '' : 's'} ignored.`, 'info');
  } catch (err) {
    if (err?.kind === 'rate_limited') state.backoffUntil = Date.now() + (err.retryAfter || 60) * 1000;
    if (err?.kind !== 'unauthorized') toast(`Couldn't refresh: ${errorMessage(err)}`, 'error');
  } finally {
    state.loading = false;
    if (!$('#app').hidden) render();
    schedulePoll();
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearTimeout(state.pollTimer);
  else if (!$('#app').hidden && needsPolling()) refresh({ silent: true });
  if (!$('#app').hidden) renderMetaLine();
});

/* ================================================================== */
/* Keyboard shortcuts                                                  */
/* ================================================================== */
function focusedLeadId() {
  return document.activeElement?.closest?.('#list .card[data-lead]')?.dataset.lead || null;
}
function focusCard(idx) {
  const cards = [...document.querySelectorAll('#list .card[data-lead]')];
  const c = idx < 0 ? cards[cards.length - 1] : cards[idx];
  if (c) { c.focus(); c.scrollIntoView({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' }); }
}
function moveFocus(delta) {
  const cards = [...document.querySelectorAll('#list .card[data-lead]')];
  if (!cards.length) return;
  const cur = document.activeElement?.closest?.('#list .card[data-lead]');
  const i = cur ? cards.indexOf(cur) + delta : (delta > 0 ? 0 : cards.length - 1);
  const pages = Math.ceil(state.lastTotal / CONFIG.PAGE_SIZE);
  if (i >= cards.length) { if (state.page < pages) { state.page++; render(); focusCard(0); } return; }
  if (i < 0) { if (state.page > 1) { state.page--; render(); focusCard(-1); } return; }
  focusCard(i);
}
function openHelp() {
  const rows = [['J', 'Next card'], ['K', 'Previous card'], ['R', 'Open reasoning for the focused card'],
    ['W', 'Write the focused card to SuperLeap (no confirmation)'], ['?', 'Show this help'], ['Esc', 'Close dialog']];
  openModal({
    title: 'Keyboard shortcuts',
    body: [
      h('table', { class: 'shortcuts' }, h('tbody', null, rows.map(([k, d]) => h('tr', null, h('th', { scope: 'row' }, h('kbd', null, k)), h('td', null, d))))),
      h('p', { class: 'muted small' }, 'Shortcuts are ignored while you type in a field. Tab into a card first, or press J.'),
      h('hr'),
      h('p', { class: 'small' }, 'Unsynced edits, the Done list and filters are stored in this browser only.'),
      h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: clearLocalData }, 'Clear local data on this browser'),
    ],
    actions: [{ label: 'Close', autofocus: true }],
  });
}
function clearLocalData() {
  for (const k of [KEYS.edits, KEYS.done, KEYS.filters]) store.remove(k);
  state.edits = {};
  state.done = {};
  state.filters = { ...DEFAULT_FILTERS };
  syncToolbar();
  activeModal?.close();
  render();
  toast('Local data cleared.', 'success');
}

document.addEventListener('keydown', (e) => {
  if (activeModal || $('#app').hidden) return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const t = e.target;
  if (t?.closest?.('input, select, textarea, [contenteditable="true"]')) {
    if (e.key === 'Escape') t.blur();
    return;
  }
  const id = focusedLeadId();
  const l = id ? state.leads.get(id) : null;
  switch (e.key) {
    case 'j': case 'J': moveFocus(1); break;
    case 'k': case 'K': moveFocus(-1); break;
    case 'r': case 'R': if (l?.reasoning) openReasoning(id); else return; break;
    case 'w': case 'W': {
      if (!l || state.inflight.has(id)) return;
      const b = writeBlocker(l);
      if (b) toast(`${l.name}: ${b}`, 'info');
      else doWrite(id);
      break;
    }
    case '?': openHelp(); break;
    default: return;
  }
  e.preventDefault();
});

/* ================================================================== */
/* Toolbar, theme, header, gate                                        */
/* ================================================================== */
function fill(sel, pairs) {
  sel.replaceChildren(...pairs.map(([v, l]) => h('option', { value: v }, l)));
}
function syncToolbar() {
  const f = state.filters;
  $('#search').value = f.q;
  $('#search-clear').hidden = !f.q;
  for (const [sel, key] of FILTER_SELECTS) {
    const el = $(sel);
    el.value = f[key];
    if (el.value !== f[key]) { f[key] = DEFAULT_FILTERS[key]; el.value = f[key]; }
  }
}
let toolbarBound = false;
function initToolbar() {
  if (!TABS.some((t) => t.id === state.filters.tab)) state.filters.tab = 'review';
  const o = opts();
  fill($('#f-status'), [['all', 'All statuses'], ...STATUS_FILTER]);
  fill($('#f-category'), [['all', 'All AI categories'], ...o.categories.map((c) => [c, c]), ['forge', 'Forge (no category)'], ['none', 'No AI value yet']]);
  fill($('#f-band'), [['all', 'Any confidence'], ['low', 'Below 0.50'], ['mid', '0.50 to 0.74'], ['high', '0.75 and above'], ['none', 'No score']]);
  fill($('#f-note'), [['all', 'All notes'], ['blank', 'No note'], ...NOTES.map((n) => [n, n])]);
  fill($('#f-mat'), [['all', 'All MAT funnels'], ...o.matFunnels.map((m) => [m, `MAT: ${m}`]), ['none', 'No MAT funnel']]);
  fill($('#f-created'), CREATED_RANGES);
  fill($('#f-sort'), [['conf-asc', 'Confidence ↑'], ['conf-desc', 'Confidence ↓'], ['newest', 'Newest'], ['oldest', 'Oldest'], ['name', 'Name A–Z']]);
  syncToolbar();
  if (toolbarBound) return;
  toolbarBound = true;
  let t;
  $('#search').addEventListener('input', (e) => {
    $('#search-clear').hidden = !e.target.value;
    clearTimeout(t);
    t = setTimeout(() => setFilter('q', e.target.value), 150);
  });
  $('#search-clear').addEventListener('click', () => {
    $('#search').value = '';
    $('#search-clear').hidden = true;
    setFilter('q', '');
    $('#search').focus();
  });
  for (const [sel, key] of FILTER_SELECTS) {
    $(sel).addEventListener('change', (e) => setFilter(key, e.target.value));
  }
  $('#clear-filters').addEventListener('click', clearFilters);
  $('#refresh-btn').addEventListener('click', () => refresh());
  $('#help-btn').addEventListener('click', openHelp);
  $('#lock-btn').addEventListener('click', () => { auth.clear(); showGate('Locked. Enter the passcode to continue.'); });
  $('#theme-btn').addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    store.set(KEYS.theme, next);
    applyTheme(next);
  });
}

function applyTheme(pref) {
  const dark = pref === 'dark' || (pref !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  const btn = $('#theme-btn');
  btn.replaceChildren(icon(dark ? 'sun' : 'moon', 18));
  btn.setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode');
  btn.setAttribute('aria-pressed', String(dark));
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  const pref = store.get(KEYS.theme, 'system');
  if (pref !== 'light' && pref !== 'dark') applyTheme('system');
});

function decorateHeader() {
  $('#help-btn').replaceChildren(icon('help', 18));
  $('#lock-btn').replaceChildren(icon('lock', 16), h('span', null, 'Lock'));
  renderMetaLine();
}

function renderEnv() {
  const env = CONFIG.ENVIRONMENT;
  const label = env === 'production' ? 'Production n8n' : env === 'staging' ? 'Staging n8n' : 'Mock data';
  const badge = $('#env-badge');
  badge.textContent = label;
  badge.className = `env-badge env-${env}`;
  let host = '';
  try { host = new URL(CONFIG.N8N_BASE_URL).host; } catch { host = 'invalid N8N_BASE_URL'; }
  badge.title = env === 'mock' ? 'Running on in-browser sample data. Nothing is sent to n8n.' : `Requests go to ${host}`;
  $('#dry-badge').hidden = !CONFIG.DRY_RUN;
  $('#scope-label').textContent = `${CONFIG.PROGRAM_SCOPE} leads with an empty Lead Category`;
  $('#gate-env').textContent = `Environment: ${label}${CONFIG.DRY_RUN ? ' · dry run' : ''}${env === 'mock' ? ` · passcode "${CONFIG.MOCK_PASSCODE}"` : ''}`;
}

function showGate(message) {
  clearTimeout(state.pollTimer);
  activeModal?.close();
  $('#app').hidden = true;
  $('#gate').hidden = false;
  $('#gate-error').textContent = message || '';
  $('#passcode').value = '';
  $('#passcode').focus();
}
function showApp() {
  $('#gate').hidden = true;
  $('#app').hidden = false;
}

async function unlock(code) {
  auth.set(code);
  try {
    const meta = await api.meta();
    state.meta = normalizeMeta(meta);
    showApp();
    initToolbar();
    render();
    if (state.meta.usedFallback.length) {
      toast(`n8n did not return ${state.meta.usedFallback.join(', ')}. Using the lists in config.js.`, 'error');
    }
    await refresh();
  } catch (err) {
    auth.clear();
    showGate(err?.kind === 'unauthorized' ? 'That passcode was not accepted.' : `Couldn't reach n8n: ${errorMessage(err)}`);
  }
}

$('#gate-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const code = $('#passcode').value.trim();
  if (!code) { $('#gate-error').textContent = 'Enter the passcode.'; return; }
  const btn = $('#gate-submit');
  btn.disabled = true;
  btn.textContent = 'Checking…';
  try { await unlock(code); } finally { btn.disabled = false; btn.textContent = 'Unlock'; }
});

setUnauthorizedHandler(() => {
  showGate('Your session ended or the passcode changed. Enter it again.');
});

/* ================================================================== */
/* Boot                                                                */
/* ================================================================== */
applyTheme(store.get(KEYS.theme, 'system'));
decorateHeader();
renderEnv();
if (auth.get()) unlock(auth.get());
else showGate();
