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
const STATUS = {
  queued: { label: 'AI not run yet', icon: '◌', tone: 'grey' },
  processing: { label: 'AI running', icon: '↻', tone: 'info' },
  ready: { label: 'Ready for review', icon: '●', tone: 'ok' },
  forge: { label: 'Forge', icon: '◆', tone: 'purple' },
  reviewed: { label: 'Reviewed', icon: '✓', tone: 'info' },
  failed: { label: 'Needs manual input', icon: '!', tone: 'warn' },
  no_linkedin: { label: 'Needs manual input', icon: '!', tone: 'warn' },
  write_failed: { label: 'Write failed', icon: '✕', tone: 'danger' },
};
const STATUS_FILTER = [
  ['ready', 'Ready for review'], ['forge', 'Forge'], ['reviewed', 'Reviewed'], ['queued', 'AI not run yet'],
  ['processing', 'AI running'], ['failed', 'Automation failed'], ['no_linkedin', 'No LinkedIn URL'],
  ['write_failed', 'Write failed'],
];
const TAB_OF = {
  ready: 'review', forge: 'review', reviewed: 'review',
  queued: 'review', processing: 'review',
  failed: 'attention', no_linkedin: 'attention', write_failed: 'attention',
};
const TABS = [
  { id: 'review', label: 'To Review' },
  { id: 'attention', label: 'Needs Attention' },
  { id: 'done', label: 'Done' },
];
const KEYS = { filters: 'lqc.filters', edits: 'lqc.edits', done: 'lqc.done', theme: 'lqc.theme' };
const DEFAULT_FILTERS = { q: '', status: 'all', category: 'all', band: 'all', note: 'all', sort: 'conf-asc', tab: 'review' };
const DAY = 86_400_000;
const EMAIL_RE = /^[^\s@<>()"',;:]+@[^\s@<>()"',;:]+\.[^\s@<>()"',;:]{2,}$/;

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
      for (const f of FIELDS) if (typeof e[f] === 'string') clean[f] = e[f].slice(0, NOTES_MAX);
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
  writeErrors: new Map(),
  pendingRequest: new Map(), // leadId -> { sig, id } for idempotent retries
  moveTarget: new Map(),
  pollTimer: null,
  backoffUntil: 0,
};
const saveEdits = () => store.set(KEYS.edits, state.edits);
const saveDone = () => store.set(KEYS.done, state.done);
const saveFilters = () => store.set(KEYS.filters, state.filters);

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
const fmtTime = (ts) => new Date(ts).toLocaleString('en-IN', {
  day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
});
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
    h('span', { class: 'toast-icon', 'aria-hidden': 'true' }, type === 'success' ? '✓' : type === 'error' ? '!' : 'i'),
    h('span', { class: 'toast-msg' }, message),
    h('button', { type: 'button', class: 'icon-btn toast-close', 'aria-label': 'Dismiss notification', onclick: () => dismiss() }, '×'));
  root.append(el);
  const t = setTimeout(dismiss, type === 'error' ? 8000 : 4500);
  function dismiss() {
    clearTimeout(t);
    el.classList.add('leaving');
    setTimeout(() => el.remove(), 180);
  }
}

/* ================================================================== */
/* Modal (focus trap, Esc, focus restore, background inert)            */
/* ================================================================== */
let activeModal = null;
let modalSeq = 0;

function openModal({ title, body, actions = [{ label: 'Close' }], wide = false, dismissible = true }) {
  if (activeModal) activeModal.close();
  const returnFocus = document.activeElement;
  const titleId = `modal-title-${++modalSeq}`;
  const footer = h('div', { class: 'modal-foot' });
  const closeBtn = h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close dialog' }, '×');
  const bodyEl = h('div', { class: 'modal-body', tabindex: '0' }, body);
  const dialog = h('div', { class: `modal${wide ? ' modal-wide' : ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId },
    h('div', { class: 'modal-head' }, h('h2', { id: titleId }, title), closeBtn),
    bodyEl, footer);
  const backdrop = h('div', { class: 'modal-backdrop' }, dialog);
  let busy = false;
  let canDismiss = dismissible;

  const mkBtn = (a) => {
    const variant = a.variant === 'primary' ? 'btn-primary' : a.variant === 'danger' ? 'btn-danger' : 'btn-secondary';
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
      setTimeout(() => backdrop.remove(), 160);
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
    return fallback.slice();
  };
  const categories = arr(raw?.categories, fb.categories, 'categories').filter((c) => CONFIG.VISIBLE_CATEGORIES.includes(c));
  return {
    categories: categories.length ? categories : CONFIG.VISIBLE_CATEGORIES.slice(),
    outcomes: arr(raw?.outcomes, fb.outcomes, 'outcomes'),
    ugYears: sortYears(arr(raw?.ugYears, fb.ugYears, 'UG years')),
    programs: arr(raw?.programs, fb.programs, 'programs'),
    usedFallback,
  };
}
const opts = () => state.meta || normalizeMeta(null);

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
function values(l) {
  const e = state.edits[l.leadId] || {};
  const d = defaults(l);
  const out = {};
  for (const f of FIELDS) out[f] = typeof e[f] === 'string' ? e[f] : d[f];
  out.qualification_notes = out.qualification_notes.trim();
  return out;
}
// Only Lead Category is required. Year, Outcomes and Notes are optional:
// left empty, they are not sent and SuperLeap keeps its current value.
function validity(l) {
  const v = values(l);
  const o = opts();
  const problems = [];
  if (!o.categories.includes(v.lead_category)) problems.push(isForge(l) ? 'Forge: choose a Lead Category' : 'Choose a Lead Category');
  if (v.year_of_ug_graduation && !o.ugYears.includes(v.year_of_ug_graduation)) problems.push('UG graduation year is not a valid option');
  if (v.outcomes_category && !o.outcomes.includes(v.outcomes_category)) problems.push('Outcomes Category is not a valid option');
  if (v.qualification_notes.length > NOTES_MAX) problems.push(`Qualification Notes must be ${NOTES_MAX} characters or fewer`);
  return problems;
}
function changes(l) {
  const v = values(l);
  const out = {};
  for (const f of FIELDS) if (v[f] && v[f] !== l.current[f]) out[f] = v[f];
  return out;
}
function canWrite(l) {
  return !state.inflight.has(l.leadId)
    && validity(l).length === 0 && Object.keys(changes(l)).length > 0;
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
  return !!(f.q.trim() || f.status !== 'all' || f.category !== 'all' || f.band !== 'all' || f.note !== 'all');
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

function renderMetaLine() {
  const parts = [];
  if (state.lastUpdated) {
    parts.push(`Updated ${state.lastUpdated.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`);
  }
  if (needsPolling() && !document.hidden) parts.push('auto-refresh on');
  $('#last-updated').textContent = parts.join(' · ');
  const btn = $('#refresh-btn');
  btn.disabled = state.loading;
  btn.textContent = state.loading ? 'Refreshing…' : 'Refresh';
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
  const startOfDay = new Date().setHours(0, 0, 0, 0);
  for (const d of Object.values(state.done)) if (d.kind === 'synced' && d.at >= startOfDay) c.syncedToday++;
  return c;
}

function renderStats() {
  const c = counts();
  const tiles = [
    ['Empty-category leads', c.total, ''],
    ['Awaiting automation', c.waiting, 'stat-info'],
    ['AI-qualified', c.ready, 'stat-ok'],
    ['Synced today', c.syncedToday, 'stat-primary'],
    ['Failed', c.failed, c.failed ? 'stat-warn' : ''],
  ];
  $('#stats').replaceChildren(...tiles.map(([label, val, cls]) =>
    h('div', { class: `stat ${cls}` },
      h('span', { class: 'stat-value' }, state.loaded ? String(val) : '–'),
      h('span', { class: 'stat-label' }, label))));
}

function tabCounts() {
  const c = { review: 0, attention: 0, done: Object.keys(state.done).length };
  for (const l of activeLeads()) c[TAB_OF[cardState(l)]]++;
  return c;
}

function renderTabs() {
  const c = tabCounts();
  $('#tabs').replaceChildren(...TABS.map((t) => {
    const sel = state.filters.tab === t.id;
    return h('button', {
      type: 'button', role: 'tab', id: `tab-${t.id}`, class: 'tab',
      'aria-selected': sel ? 'true' : 'false', 'aria-controls': 'panel', tabindex: sel ? '0' : '-1',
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
        `Select all high-confidence (≥${CONFIG.HIGH_CONFIDENCE.toFixed(2)})`),
      n ? h('button', { type: 'button', class: 'btn btn-ghost btn-sm', dataset: { focus: 'bulk-clear' }, onclick: () => { state.selected.clear(); render(); } }, 'Clear selection') : null,
      h('button', { type: 'button', class: 'btn btn-primary btn-sm', disabled: n === 0, dataset: { focus: 'bulk-write' }, onclick: openBulkWrite },
        `Write selected (${n})`),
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
  window.scrollTo({ top: Math.max(0, $('#tabs').getBoundingClientRect().top + window.scrollY - 12), behavior: reducedMotion() ? 'auto' : 'smooth' });
}

function emptyState(title, text, action) {
  return h('div', { class: 'empty' },
    h('div', { class: 'empty-mark', 'aria-hidden': 'true' }, '✓'),
    h('h3', null, title),
    text ? h('p', { class: 'muted' }, text) : null,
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
    h('div', { class: 'sk sk-title' }), h('div', { class: 'sk sk-1' }), h('div', { class: 'sk sk-2' }),
    h('div', { class: 'sk sk-3' }), h('div', { class: 'sk sk-2' }));
}

/* ---------- small components ---------- */
function categoryBadge(c) {
  const cls = { High: 'cat-high', Medium: 'cat-medium', 'Lower Medium': 'cat-lower-medium', Low: 'cat-low', Forge: 'cat-forge' }[c] || 'cat-low';
  return h('span', { class: `badge ${cls}` }, c);
}
function noteBadge(n) {
  return n
    ? h('span', { class: `badge ${n === 'Forge' ? 'cat-forge' : 'badge-note'}`, title: 'AI qualification note' }, n)
    : h('span', { class: 'muted small' }, 'No note');
}
function statusChip(st) {
  const info = STATUS[st];
  return h('span', { class: `chip chip-${info.tone}` }, h('span', { 'aria-hidden': 'true' }, info.icon), ' ', info.label);
}
function alertBox(tone, title, text, action) {
  return h('div', { class: `alert alert-${tone}`, role: tone === 'danger' ? 'alert' : null },
    h('strong', null, title), text ? h('p', null, text) : null, action || null);
}
function field(label, forId, control, hint) {
  return h('div', { class: 'field' },
    h('div', { class: 'field-label' }, h('label', { for: forId }, label), hint ? h('span', { class: 'field-hint' }, hint) : null),
    control);
}
function staticField(label, content, hint) {
  return h('div', { class: 'field' },
    h('div', { class: 'field-label' }, h('span', null, label), hint ? h('span', { class: 'field-hint' }, hint) : null),
    h('div', { class: 'field-static' }, content));
}
function selectEl({ id, options, value, placeholder, disabled, focus, invalid, required, onChange, label }) {
  return h('select', {
    id, class: `select${invalid ? ' is-invalid' : ''}`, disabled: !!disabled, required: !!required,
    'aria-invalid': invalid ? 'true' : null, 'aria-label': label || null, dataset: { focus },
    onchange: (e) => onChange(e.target.value), value: value ?? '',
  },
  placeholder !== undefined ? h('option', { value: '' }, placeholder) : null,
  options.map((o) => h('option', { value: o }, o)));
}
function gauge(score) {
  if (score == null) return h('span', { class: 'muted' }, 'No score yet');
  const b = band(score);
  const label = { low: 'Review carefully', mid: 'Moderate', high: 'Confident' }[b];
  const fill = h('div', { class: 'gauge-fill' });
  fill.style.width = `${Math.round(score * 100)}%`;
  return h('div', { class: `gauge-wrap band-${b}` },
    h('div', { class: 'gauge', role: 'meter', 'aria-valuemin': '0', 'aria-valuemax': '1', 'aria-valuenow': score.toFixed(2), 'aria-label': `Confidence ${score.toFixed(2)}, ${label}` }, fill),
    h('span', { class: 'gauge-num' }, score.toFixed(2)),
    h('span', { class: 'gauge-label' }, b === 'low' ? '⚠ ' : '', label));
}
function linkedinLink(url, id) {
  if (!url) return h('span', { class: 'muted' }, 'No LinkedIn URL');
  let u;
  try { u = new URL(url); } catch { return h('span', { class: 'muted', title: url }, 'Invalid URL: ', truncate(url, 40)); }
  if (!/^https?:$/.test(u.protocol) || !/(^|\.)linkedin\.com$/i.test(u.hostname)) {
    return h('span', { class: 'muted', title: url }, 'Not a LinkedIn URL: ', truncate(url, 40));
  }
  const display = truncate(`linkedin.com${u.pathname}`.replace(/\/+$/, ''), 44);
  return h('a', { href: u.href, target: '_blank', rel: 'noopener noreferrer', class: 'link', title: u.href, dataset: { focus: `li:${id}` } },
    display, h('span', { 'aria-hidden': 'true' }, ' ↗'), h('span', { class: 'sr-only' }, ' (opens in a new tab)'));
}
function emailContent(email, id) {
  if (!email) return h('span', { class: 'muted' }, 'No email');
  return h('div', { class: 'email-row' },
    EMAIL_RE.test(email) ? h('a', { href: `mailto:${email}`, class: 'link email', dataset: { focus: `mail:${id}` } }, email) : h('span', { class: 'email' }, email),
    h('button', { type: 'button', class: 'btn btn-ghost btn-xs', 'aria-label': `Copy email ${email}`, dataset: { focus: `copy:${id}` }, onclick: () => copyText(email, 'Email copied') }, 'Copy'));
}
async function copyText(text, okMsg) {
  try {
    await navigator.clipboard.writeText(text);
    toast(okMsg, 'success');
  } catch {
    const ta = h('textarea', { class: 'sr-only', readonly: true });
    ta.value = text;
    document.body.append(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    toast(ok ? okMsg : 'Copy failed. Select the text and copy it manually.', ok ? 'success' : 'error');
  }
}
// Free-text notes with the standard notes offered as suggestions.
// Typing updates the saved value without redrawing the page, so the cursor stays put.
function notesInput(l, s, value, busy) {
  const id = l.leadId;
  const listId = `qn-list-${s}`;
  return h('div', null,
    h('input', {
      id: `qn-${s}`, class: 'input', type: 'text', maxlength: String(NOTES_MAX), list: listId,
      placeholder: 'Optional, e.g. Old, Fresher, Forge', autocomplete: 'off', value, disabled: busy,
      dataset: { focus: `qn:${id}` },
      oninput: (e) => {
        const ed = state.edits[id] || (state.edits[id] = {});
        ed.qualification_notes = e.target.value.slice(0, NOTES_MAX);
        ed.updatedAt = Date.now();
        saveEdits();
      },
    }),
    h('datalist', { id: listId }, NOTES.map((n) => h('option', { value: n }))));
}

/* ---------- Lead card ---------- */
function renderCard(l) {
  const id = l.leadId;
  const s = sid(id);
  const st = cardState(l);
  const busy = state.inflight.has(id);
  const card = h('article', {
    class: `card tone-${STATUS[st].tone}${busy ? ' is-busy' : ''}${state.selected.has(id) ? ' is-selected' : ''}`,
    tabindex: '0', 'aria-labelledby': `n-${s}`, 'aria-busy': busy ? 'true' : null,
    dataset: { lead: id, focus: `card:${id}` },
  });

  const selectable = state.bulkMode && canWrite(l);
  card.append(h('header', { class: 'card-head' },
    state.bulkMode
      ? h('input', {
        type: 'checkbox', class: 'card-check', 'aria-label': `Select ${l.name}`,
        checked: state.selected.has(id), disabled: !selectable,
        title: selectable ? null : 'Choose a Lead Category first', dataset: { focus: `sel:${id}` },
        onchange: (e) => { if (e.target.checked) state.selected.add(id); else state.selected.delete(id); render(); },
      })
      : null,
    h('div', { class: 'card-title' },
      h('h3', { id: `n-${s}` }, l.name),
      h('p', { class: 'card-sub' }, 'ID ', h('code', null, id), h('span', { 'aria-hidden': 'true' }, ' · '), l.program || 'No program')),
    statusChip(st)));

  if (l.status === 'queued') {
    card.append(h('p', { class: 'ai-pending' }, h('span', { 'aria-hidden': 'true' }, '◌'),
      ' AI hasn’t qualified this lead yet. Fill the fields yourself, or wait and the AI values will appear here.'));
  }
  if (l.status === 'processing') {
    card.append(h('p', { class: 'ai-pending' }, h('span', { class: 'spinner spinner-sm', 'aria-hidden': 'true' }),
      ' AI is qualifying this lead now. Its values will appear automatically.'));
  }
  if (st === 'failed') {
    card.append(alertBox('warn', 'Needs manual input: automation failed', l.error || 'No reason was recorded.',
      h('button', { type: 'button', class: 'btn btn-secondary btn-sm', disabled: busy, dataset: { focus: `retry:${id}` }, onclick: () => doRetry(id) },
        busy ? 'Retrying…' : 'Retry qualification')));
  }
  if (st === 'no_linkedin') {
    card.append(alertBox('warn', 'Needs manual input: no LinkedIn URL', 'SuperLeap has no LinkedIn URL for this lead, so the automation cannot run. Fill the fields below yourself.'));
  }
  if (isForge(l)) {
    card.append(alertBox('purple', 'Forge: choose category manually', 'The AI left the category empty for this 2025–2027 graduate. Pick one before writing.'));
  }
  if (st === 'write_failed') {
    card.append(alertBox('danger', 'Write to SuperLeap failed', state.writeErrors.get(id),
      h('button', { type: 'button', class: 'btn btn-secondary btn-sm', disabled: busy, dataset: { focus: `rewrite:${id}` }, onclick: () => retryWrite(id) },
        busy ? 'Retrying…' : 'Retry write')));
  }
  if (l.linkedinUrl && state.dupUrls.has(normUrl(l.linkedinUrl))) {
    card.append(h('p', { class: 'note-inline' }, 'ⓘ Another lead in this queue has the same LinkedIn URL.'));
  }

  const v = values(l);
  const o = opts();
  const aiYearHint = l.aiUgYear
    ? (mapYear(l.aiUgYear, o.ugYears) ? `AI: ${l.aiUgYear}` : `AI: ${l.aiUgYear} (not a SuperLeap option)`)
    : 'Optional';
  const notesHint = l.qualificationNotes ? `AI: ${l.qualificationNotes}`
    : l.current.qualification_notes ? 'From SuperLeap' : 'Optional';
  card.append(h('div', { class: 'fields' },
    field('Lead Category', `cat-${s}`,
      h('div', { class: 'with-badge' },
        selectEl({ id: `cat-${s}`, options: o.categories, value: v.lead_category, placeholder: 'Choose category', disabled: busy, focus: `cat:${id}`, invalid: !o.categories.includes(v.lead_category), required: true, onChange: (val) => setField(id, 'lead_category', val) }),
        v.lead_category ? categoryBadge(v.lead_category) : null),
      h('span', null, 'AI: ', l.aiCategory ? categoryBadge(l.aiCategory) : isForge(l) ? categoryBadge('Forge') : 'none')),
    field('Qualification Notes', `qn-${s}`, notesInput(l, s, v.qualification_notes, busy), notesHint),
    staticField('Email', emailContent(l.email, id)),
    staticField('Reasoning',
      h('div', { class: 'row-gap' },
        h('button', { type: 'button', class: 'btn btn-secondary btn-sm', dataset: { focus: `rsn:${id}` }, onclick: () => openReasoning(id) }, 'View reasoning'),
        noteBadge(l.qualificationNotes))),
    staticField('Confidence Score', gauge(l.confidenceScore)),
    field('Year of UG Graduation', `yr-${s}`,
      selectEl({ id: `yr-${s}`, options: o.ugYears, value: v.year_of_ug_graduation, placeholder: 'Not set (optional)', disabled: busy, focus: `yr:${id}`, onChange: (val) => setField(id, 'year_of_ug_graduation', val) }),
      aiYearHint),
    staticField('LinkedIn URL', linkedinLink(l.linkedinUrl, id)),
    field('Outcomes Category', `oc-${s}`,
      selectEl({ id: `oc-${s}`, options: o.outcomes, value: v.outcomes_category, placeholder: 'Not set (optional)', disabled: busy, focus: `oc:${id}`, onChange: (val) => setField(id, 'outcomes_category', val) }),
      l.current.outcomes_category ? `SuperLeap: ${l.current.outcomes_category}` : 'Optional'),
  ));

  const problems = validity(l);
  const ch = changes(l);
  const reviewed = !!state.edits[id]?.reviewed;
  const edited = !!state.edits[id] && FIELDS.some((f) => typeof state.edits[id][f] === 'string');
  const helpId = `help-${s}`;
  const n = Object.keys(ch).length;
  const helpText = problems.length ? problems.join(' · ')
    : n ? `${n} field${n === 1 ? '' : 's'} will be written${edited && !reviewed ? ' · edited locally, not synced' : ''}.`
      : 'Nothing to write: values already match SuperLeap.';
  const target = state.moveTarget.get(id) || '';

  card.append(h('footer', { class: 'card-foot' },
    h('p', { id: helpId, class: `card-help${problems.length ? ' is-warn' : ''}` }, problems.length ? '⚠ ' : '', helpText),
    h('div', { class: 'card-actions' },
      h('button', { type: 'button', class: 'btn btn-primary', disabled: busy || !canWrite(l), 'aria-describedby': helpId, dataset: { focus: `write:${id}` }, onclick: () => openWriteConfirm(id) },
        busy ? h('span', { class: 'spinner spinner-sm', 'aria-hidden': 'true' }) : null, busy ? 'Working…' : 'Write to SuperLeap'),
      h('button', { type: 'button', class: 'btn btn-secondary', disabled: busy, 'aria-pressed': reviewed ? 'true' : 'false', dataset: { focus: `rev:${id}` }, onclick: () => toggleReviewed(id) },
        reviewed ? 'Unmark reviewed' : 'Mark as reviewed')),
    h('div', { class: 'move-row' },
      selectEl({ id: `mv-${s}`, options: o.programs.filter((p) => p !== l.program), value: target, placeholder: 'Move to…', disabled: busy, focus: `mv:${id}`, label: `Move ${l.name} to another program`, onChange: (val) => { if (val) state.moveTarget.set(id, val); else state.moveTarget.delete(id); render(); } }),
      h('button', { type: 'button', class: 'btn btn-ghost btn-sm', disabled: busy || !target, dataset: { focus: `mvb:${id}` }, onclick: () => openMoveConfirm(id) }, 'Move')),
    h('a', { href: recordUrl(id), target: '_blank', rel: 'noopener noreferrer', class: 'link small' }, 'Open in SuperLeap', h('span', { 'aria-hidden': 'true' }, ' ↗'), h('span', { class: 'sr-only' }, ' (opens in a new tab)')),
  ));
  return card;
}

function renderDoneCard([id, d]) {
  const moved = d.kind === 'moved';
  return h('article', { class: 'card card-done', tabindex: '0', dataset: { lead: id, focus: `card:${id}` } },
    h('header', { class: 'card-head' },
      h('div', { class: 'card-title' }, h('h3', null, d.name || id), h('p', { class: 'card-sub' }, 'ID ', h('code', null, id))),
      h('span', { class: `chip ${moved ? 'chip-info' : 'chip-ok'}` }, h('span', { 'aria-hidden': 'true' }, moved ? '→' : '✓'), ' ', moved ? `Moved to ${d.to}` : 'Synced')),
    h('p', { class: 'small' }, `${moved ? 'Moved' : 'Written'} ${fmtTime(d.at)} `, d.dryRun ? h('span', { class: 'badge badge-dry' }, 'Dry run: Test sheet') : null),
    d.values ? h('dl', { class: 'done-values' }, Object.entries(d.values).map(([f, val]) => [h('dt', null, FIELD_LABEL[f] || f), h('dd', null, val)])) : null,
    h('a', { href: recordUrl(id), target: '_blank', rel: 'noopener noreferrer', class: 'link small' }, 'Open in SuperLeap', h('span', { 'aria-hidden': 'true' }, ' ↗'), h('span', { class: 'sr-only' }, ' (opens in a new tab)')));
}

/* ================================================================== */
/* Actions                                                             */
/* ================================================================== */
function setField(id, f, val) {
  const e = state.edits[id] || (state.edits[id] = {});
  e[f] = val;
  e.updatedAt = Date.now();
  state.writeErrors.delete(id);
  saveEdits();
  render();
}

function toggleReviewed(id) {
  const l = state.leads.get(id);
  if (!l) return;
  const e = state.edits[id] || (state.edits[id] = {});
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
  if (!l) return;
  const bullets = l.reasoning ? l.reasoning.split(/\s*•\s*/).map((x) => x.trim()).filter(Boolean).slice(0, 300) : [];
  openModal({
    title: `Reasoning · ${l.name}`,
    wide: true,
    body: [
      h('div', { class: 'row-gap reasoning-meta' },
        l.aiCategory ? categoryBadge(l.aiCategory) : isForge(l) ? categoryBadge('Forge') : null,
        noteBadge(l.qualificationNotes),
        l.confidenceScore != null ? h('span', { class: 'small' }, `Confidence ${l.confidenceScore.toFixed(2)}`) : null,
        l.aiUgYear ? h('span', { class: 'small' }, `UG year ${l.aiUgYear}`) : null),
      bullets.length
        ? h('ul', { class: 'reasoning' }, bullets.map((b) => h('li', null, b)))
        : h('p', { class: 'muted' }, aiPending(l) ? 'The AI hasn’t qualified this lead yet.' : 'No reasoning was recorded for this lead.'),
    ],
    actions: [{ label: 'Close', autofocus: true }],
  });
}

function openWriteConfirm(id) {
  const l = state.leads.get(id);
  if (!l) return;
  if (!canWrite(l)) {
    const p = validity(l);
    toast(p.length ? `${l.name}: ${p[0]}` : `${l.name}: nothing to write`, 'error');
    return;
  }
  const ch = changes(l);
  const v = values(l);
  requestIdFor(id, ch);
  const table = h('table', { class: 'diff' },
    h('caption', { class: 'sr-only' }, 'Changes to be written'),
    h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Field'), h('th', { scope: 'col' }, 'Before'), h('th', { scope: 'col' }, 'After'))),
    h('tbody', null, FIELDS.map((f) => {
      const changed = f in ch;
      return h('tr', { class: changed ? 'changed' : '' },
        h('th', { scope: 'row' }, FIELD_LABEL[f]),
        h('td', null, l.current[f] || h('span', { class: 'muted' }, '(empty)')),
        h('td', null, v[f] || h('span', { class: 'muted' }, '(not set)'),
          changed ? h('span', { class: 'diff-tag' }, 'changed') : h('span', { class: 'muted small' }, ' not sent')));
    })));
  const n = Object.keys(ch).length;
  openModal({
    title: `Write ${l.name} to SuperLeap?`,
    body: [
      CONFIG.DRY_RUN ? h('p', { class: 'notice notice-dry' }, 'Dry run: this goes to the Test sheet, not SuperLeap.') : null,
      aiPending(l) ? h('p', { class: 'notice notice-dry' }, 'The AI hasn’t qualified this lead yet. You are writing your own values.') : null,
      table,
      h('p', { class: 'muted small' }, `Only the ${n} changed field${n === 1 ? '' : 's'} will be sent. Fields left empty keep their current value in SuperLeap.`),
    ],
    actions: [
      { label: 'Cancel' },
      { label: CONFIG.DRY_RUN ? 'Write to Test sheet' : 'Write to SuperLeap', variant: 'primary', autofocus: true,
        onClick: async (m) => { m.setBusy(true); await doWrite(id); m.close(); } },
    ],
  });
}

async function doWrite(id, { quiet = false } = {}) {
  const l = state.leads.get(id);
  if (!l) return { ok: false, error: 'Lead no longer in the queue.' };
  if (state.inflight.has(id)) return { ok: false, error: 'Already in progress.' };
  const problems = validity(l);
  if (problems.length) return { ok: false, error: problems[0] };
  const ch = changes(l);
  if (!Object.keys(ch).length) return { ok: false, error: 'Nothing to write.' };
  if (Object.values(ch).some((x) => !x || !String(x).trim())) return { ok: false, error: 'Refusing to write a blank value.' };

  const requestId = requestIdFor(id, ch);
  const before = {};
  for (const f of Object.keys(ch)) before[f] = l.current[f] || '';

  state.inflight.add(id);
  render();
  try {
    const res = await api.writeback({ leadId: id, requestId, changes: ch, before, dryRun: CONFIG.DRY_RUN });
    const wasDry = typeof res?.dryRun === 'boolean' ? res.dryRun : CONFIG.DRY_RUN;
    state.done[id] = { kind: 'synced', at: Date.now(), name: l.name, program: l.program, values: ch, dryRun: wasDry };
    delete state.edits[id];
    state.writeErrors.delete(id);
    state.pendingRequest.delete(id);
    state.selected.delete(id);
    state.moveTarget.delete(id);
    saveDone();
    saveEdits();
    if (!quiet) toast(`${l.name}: ${wasDry ? 'written to the Test sheet (dry run)' : 'synced to SuperLeap'}`, 'success');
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

function retryWrite(id) {
  const l = state.leads.get(id);
  if (!l) return;
  const p = state.pendingRequest.get(id);
  if (p && p.sig === JSON.stringify(changes(l)) && validity(l).length === 0) doWrite(id);
  else openWriteConfirm(id);
}

function openMoveConfirm(id) {
  const l = state.leads.get(id);
  const to = state.moveTarget.get(id);
  if (!l || !to) return;
  const from = l.program || '(no program)';
  openModal({
    title: 'Move lead to another program?',
    body: [
      CONFIG.DRY_RUN ? h('p', { class: 'notice notice-dry' }, 'Dry run: this goes to the Test sheet, not SuperLeap.') : null,
      h('p', null, `Move ${l.name} from ${from} to ${to}?`),
      h('p', { class: 'muted small' }, `Program Name becomes ${to} and Transferred From is set to ${from}. The lead leaves this queue.`),
    ],
    actions: [
      { label: 'Cancel' },
      { label: `Move to ${to}`, variant: 'primary', autofocus: true,
        onClick: async (m) => { m.setBusy(true); await doMove(id, to); m.close(); } },
    ],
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
    state.moveTarget.delete(id);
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
    toast(`${l.name} queued for re-qualification. It's back in To Review while the AI runs.`, 'success');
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
  else toast(`Selected ${added} lead${added === 1 ? '' : 's'}${skipped ? `. ${skipped} skipped: no Lead Category chosen yet.` : '.'}`, added ? 'success' : 'info');
}

function openBulkWrite() {
  const ids = selectedWritable();
  if (!ids.length) return;
  const list = h('ol', { class: 'bulk-list' }, ids.map((id) => {
    const l = state.leads.get(id);
    const v = values(l);
    const summary = [v.lead_category, v.qualification_notes, v.year_of_ug_graduation, v.outcomes_category].filter(Boolean).join(' · ');
    return h('li', { dataset: { bulk: id } },
      h('span', { class: 'bulk-name' }, l.name),
      h('span', { class: 'muted small' }, ` ${summary}`),
      h('span', { class: 'bulk-result' }));
  }));
  const progress = h('progress', { max: String(ids.length), value: '0', 'aria-label': 'Bulk write progress' });
  progress.hidden = true;
  const status = h('p', { class: 'small', role: 'status' },
    CONFIG.DRY_RUN ? `Dry run: ${ids.length} leads go to the Test sheet, one at a time.` : `${ids.length} leads will be written to SuperLeap, one at a time.`);

  const m = openModal({
    title: `Write ${ids.length} lead${ids.length === 1 ? '' : 's'}?`,
    wide: true,
    body: [status, progress, list],
    actions: [{ label: 'Cancel' }, { label: `Write ${ids.length} lead${ids.length === 1 ? '' : 's'}`, variant: 'primary', autofocus: true, onClick: run }],
  });

  async function run() {
    let stop = false;
    let ok = 0;
    let fail = 0;
    let done = 0;
    m.setDismissible(false);
    m.setActions([{ label: 'Stop after current', onClick: (c) => { stop = true; c.setActions([{ label: 'Stopping…', disabled: true }]); } }]);
    progress.hidden = false;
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
  }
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
    ['W', 'Write the focused card to SuperLeap'], ['?', 'Show this help'], ['Esc', 'Close dialog']];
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
  switch (e.key) {
    case 'j': case 'J': moveFocus(1); break;
    case 'k': case 'K': moveFocus(-1); break;
    case 'r': case 'R': if (id && state.leads.has(id)) openReasoning(id); else return; break;
    case 'w': case 'W': if (id && state.leads.has(id)) openWriteConfirm(id); else return; break;
    case '?': openHelp(); break;
    default: return;
  }
  e.preventDefault();
});

/* ================================================================== */
/* Toolbar, theme, gate                                                */
/* ================================================================== */
function fill(sel, pairs) {
  sel.replaceChildren(...pairs.map(([v, l]) => h('option', { value: v }, l)));
}
function syncToolbar() {
  const f = state.filters;
  $('#search').value = f.q;
  for (const [sel, key] of [['#f-status', 'status'], ['#f-category', 'category'], ['#f-band', 'band'], ['#f-note', 'note'], ['#f-sort', 'sort']]) {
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
  fill($('#f-sort'), [['conf-asc', 'Confidence: low to high'], ['conf-desc', 'Confidence: high to low'], ['newest', 'Newest first'], ['name', 'Name A–Z']]);
  syncToolbar();
  if (toolbarBound) return;
  toolbarBound = true;
  let t;
  $('#search').addEventListener('input', (e) => { clearTimeout(t); t = setTimeout(() => setFilter('q', e.target.value), 150); });
  for (const [sel, key] of [['#f-status', 'status'], ['#f-category', 'category'], ['#f-band', 'band'], ['#f-note', 'note'], ['#f-sort', 'sort']]) {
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
  btn.textContent = dark ? '☀' : '☾';
  btn.setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode');
  btn.setAttribute('aria-pressed', String(dark));
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  const pref = store.get(KEYS.theme, 'system');
  if (pref !== 'light' && pref !== 'dark') applyTheme('system');
});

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
renderEnv();
if (auth.get()) unlock(auth.get());
else showGate();
