import { CONFIG } from './config.js';

const TOKEN_KEY = 'lqc.token';
const isMock = CONFIG.ENVIRONMENT === 'mock';
const WRITE_FIELDS = ['lead_category', 'year_of_ug_graduation', 'outcomes_category', 'qualification_notes'];
const STATUSES = ['queued', 'processing', 'ready', 'failed', 'no_linkedin'];

export class ApiError extends Error {
  constructor(kind, message, { status = 0, retryAfter = 0 } = {}) {
    super(message);
    this.name = 'ApiError';
    this.kind = kind; // network | timeout | unauthorized | rate_limited | server | rejected | bad_response | invalid | config
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

/* ---------- auth token (sessionStorage) ---------- */
export const auth = {
  get() { try { return sessionStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; } },
  set(t) { try { sessionStorage.setItem(TOKEN_KEY, t); } catch { /* storage blocked */ } },
  clear() { try { sessionStorage.removeItem(TOKEN_KEY); } catch { /* storage blocked */ } },
};

let unauthorizedHandler = () => {};
export function setUnauthorizedHandler(fn) { unauthorizedHandler = typeof fn === 'function' ? fn : () => {}; }
function unauthorized() {
  auth.clear();
  unauthorizedHandler();
  return new ApiError('unauthorized', 'Passcode not accepted.', { status: 401 });
}

export function newRequestId() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- HTTP ---------- */
async function request(method, path, { query, body } = {}) {
  let url;
  try {
    url = new URL(CONFIG.N8N_BASE_URL.replace(/\/+$/, '') + path);
  } catch {
    throw new ApiError('config', 'N8N_BASE_URL in config.js is not a valid URL.');
  }
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    }
  }
  const headers = { 'X-Console-Token': auth.get(), Accept: 'application/json' };
  if (body) headers['Content-Type'] = 'application/json';

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), CONFIG.REQUEST_TIMEOUT_MS);
  let res;
  try {
    res = await fetch(url, {
      method, headers, body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal, cache: 'no-store', credentials: 'omit', mode: 'cors',
    });
  } catch (e) {
    if (e?.name === 'AbortError') {
      throw new ApiError('timeout', 'n8n did not respond in time. Retrying is safe.');
    }
    throw new ApiError('network', 'Network error or blocked by CORS. Check your connection and the n8n CORS origin.');
  } finally {
    clearTimeout(timer);
  }

  if (res.status === 401 || res.status === 403) throw unauthorized();
  if (res.status === 429) {
    const ra = Number(res.headers.get('Retry-After')) || 30;
    throw new ApiError('rate_limited', `Too many requests. Wait ${ra}s and try again.`, { status: 429, retryAfter: ra });
  }
  if (res.status === 504 || res.status === 524) {
    throw new ApiError('timeout', 'n8n timed out. Retrying is safe: each write carries a request ID.', { status: res.status });
  }

  const text = await res.text().catch(() => '');
  let data = null;
  if (text) { try { data = JSON.parse(text); } catch { data = null; } }

  if (!res.ok || (data && data.ok === false)) {
    const msg = typeof data?.error === 'string' && data.error.trim()
      ? data.error.slice(0, 300)
      : `n8n returned HTTP ${res.status}.`;
    throw new ApiError(res.ok ? 'rejected' : 'server', msg, { status: res.status });
  }
  if (!data || typeof data !== 'object') {
    throw new ApiError('bad_response', 'n8n returned a response that is not JSON.', { status: res.status });
  }
  return data;
}

function assertWrite(p) {
  if (!p?.leadId || !p.requestId) throw new ApiError('invalid', 'Missing lead ID or request ID.');
  const keys = Object.keys(p.changes || {});
  if (!keys.length) throw new ApiError('invalid', 'Nothing to write.');
  for (const k of keys) {
    if (!WRITE_FIELDS.includes(k)) throw new ApiError('invalid', `Field "${k}" is not allowed.`);
    const v = p.changes[k];
    if (typeof v !== 'string' || !v.trim()) throw new ApiError('invalid', 'Refusing to write a blank value.');
    if (v.length > 500) throw new ApiError('invalid', 'A value is longer than 500 characters.');
  }
}

/* ---------- Public API ---------- */
export const api = {
  meta() {
    return isMock ? mock.meta() : request('GET', '/console/meta');
  },

  async leads({ program } = {}) {
    if (isMock) return mock.leads();
    const all = [];
    for (let page = 1; page <= 25; page++) {
      const data = await request('GET', '/console/leads', { query: { program, page, pageSize: 200 } });
      const batch = Array.isArray(data.leads) ? data.leads : [];
      all.push(...batch);
      if (!data.hasMore || batch.length === 0) break;
    }
    return all;
  },

  writeback(p) {
    assertWrite(p);
    return isMock ? mock.writeback(p) : request('POST', '/console/writeback', { body: p });
  },

  move(p) {
    if (!p?.leadId || !p.toProgram || !p.requestId) throw new ApiError('invalid', 'Missing lead, program or request ID.');
    return isMock ? mock.move(p) : request('POST', '/console/move', { body: p });
  },

  retry(p) {
    if (!p?.leadId) throw new ApiError('invalid', 'Missing lead ID.');
    return isMock ? mock.retry(p) : request('POST', '/console/retry', { body: p });
  },
};

/* ---------- Normalisation (never trust the API) ---------- */
const s = (v, max = 500) => (v === null || v === undefined ? '' : String(v)).trim().slice(0, max);

export function normalizeLead(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const leadId = s(raw.leadId, 120);
  if (!leadId) return null;

  let aiCategory = s(raw.aiCategory, 40);
  let notes = s(raw.qualificationNotes, 40);
  if (aiCategory === 'None') aiCategory = '';
  if (notes === 'None') notes = '';
  if (aiCategory === 'Forge') { aiCategory = ''; notes = 'Forge'; } // legacy rows store "Forge" as the category

  const n = raw.confidenceScore === '' || raw.confidenceScore == null ? NaN : Number(raw.confidenceScore);
  const linkedinUrl = s(raw.linkedinUrl, 600);
  let status = STATUSES.includes(raw.status) ? raw.status : 'queued';
  if (!linkedinUrl && (status === 'queued' || status === 'processing')) status = 'no_linkedin';
  const created = typeof raw.createdAt === 'number' ? raw.createdAt : Number(raw.createdAt) || Date.parse(raw.createdAt);

  return {
    leadId,
    name: s(raw.name, 200) || '(no name)',
    email: s(raw.email, 254),
    linkedinUrl,
    program: s(raw.program, 80),
    matFunnel: s(raw.matFunnel, 40),
    aiCategory,
    qualificationNotes: notes,
    reasoning: s(raw.reasoning, 20000),
    confidenceScore: Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : null,
    aiUgYear: s(raw.ugGradYear, 12),
    aiOutcomes: s(raw.aiOutcomesCategory, 40),
    current: {
      lead_category: s(raw.currentLeadCategory, 40),
      year_of_ug_graduation: s(raw.currentUgYear, 40),
      outcomes_category: s(raw.outcomesCategory, 40),
      qualification_notes: s(raw.currentQualificationNotes, 500),
    },
    status,
    error: s(raw.error, 500),
    createdAt: Number.isFinite(created) ? created : 0,
  };
}

/* ---------- In-browser mock backend (ENVIRONMENT: 'mock') ---------- */
function sampleReasoning(year, cat, notes) {
  return [
    `STEP 1 — HARD FILTERS: profile accessible, not military, UG graduation year ${year}.`,
    `UG graduation year ${year} taken from the explicit end date on the profile.`,
    notes === 'Forge' ? `Rule H applies (${year}), so STEP 2 was checked first.` : `STEP 1.5: qualification note set to '${notes}'.`,
    cat === 'High' ? 'Rule (b): qualifying role at a High brand company.' : 'No High brand UG college or company in a qualifying role.',
    notes === 'Forge' ? 'No High criterion met: lead_category left empty, note Forge.' : `Final decision: ${cat}.`,
  ].join(' • ');
}

const mock = (() => {
  const FIRST = ['Aanya', 'Kabir', 'Meera', 'Rohan', 'Ishita', 'Vikram', 'Sana', 'Arjun', 'Neha', 'Dev',
    'Tara', 'Kunal', 'Pooja', 'Nikhil', 'Zara', 'Aditya', 'Kavya', 'Rahul', 'Simran', 'Yash', 'Anika',
    'Farhan', 'Divya', 'Siddharth', 'Lavanya', 'Manav', 'Ritika', 'Omkar', 'Prisha', 'Rehan'];
  const LAST = ['Sharma', 'Iyer', 'Kapoor', 'Menon', 'Reddy', 'Bose', 'Khan', 'Patel', 'Nair', 'Gupta',
    'Rao', 'Das', 'Joshi', 'Mehta', 'Shetty'];
  const CATS = ['High', 'Medium', 'Lower Medium', 'Low'];
  const MATS = ['TNB', 'TS', 'TSNC', 'TC'];
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const t0 = Date.now();

  const rows = FIRST.map((first, i) => {
    const last = LAST[(i * 4) % LAST.length];
    const slug = `${first}-${last}-sample-${i}`.toLowerCase();
    const year = String(2009 + Math.floor(rnd() * 19));
    const y = Number(year);
    let cat = CATS[Math.floor(rnd() * 4)];
    let notes = '';
    if (y <= 2010) { cat = 'Low'; notes = 'Old'; }
    else if (y <= 2016) notes = 'Old';
    else if (y >= 2025) {
      if (cat === 'High') notes = y <= 2026 ? 'Fresher' : '';
      else { cat = ''; notes = 'Forge'; }
    }
    const conf = Math.round((0.3 + rnd() * 0.69) * 100) / 100;
    let status = 'ready';
    if (i % 10 === 3) status = 'queued';
    else if (i % 10 === 6) status = 'processing';
    else if (i === 8 || i === 19) status = 'failed';
    else if (i === 14) status = 'no_linkedin';
    return {
      leadId: `MOCK-${1000 + i}`,
      name: `${first} ${last}`,
      email: i === 11 ? '' : `${slug}@example.com`,
      linkedinUrl: status === 'no_linkedin' ? '' : `https://www.linkedin.com/in/${slug}`,
      program: 'PGP',
      matFunnel: MATS[i % 4],
      status,
      error: i === 8 ? 'apify_failed: the LinkedIn profile could not be scraped.'
        : i === 19 ? 'claude_parse: model output could not be parsed.' : '',
      outcomesCategory: i % 9 === 0 ? 'H3' : '',
      currentUgYear: '',
      currentQualificationNotes: '',
      createdAt: t0 - i * 26 * 3_600_000,
      final: { aiCategory: cat, qualificationNotes: notes, confidenceScore: conf, ugGradYear: year,
        reasoning: sampleReasoning(year, cat, notes) },
      readyAt: status === 'queued' ? t0 + 40_000 : status === 'processing' ? t0 + 25_000 : 0,
    };
  });
  rows[12].final = { ...rows[12].final, aiCategory: 'Forge', qualificationNotes: 'Forge' };
  rows[5].final = { ...rows[5].final, reasoning: '' };
  rows[7].final = { ...rows[7].final, confidenceScore: 0.38 };
  rows[29].linkedinUrl = rows[28].linkedinUrl;
  rows.push({ ...rows[2] });

  const blank = { aiCategory: '', qualificationNotes: '', confidenceScore: null, ugGradYear: '', reasoning: '' };
  const view = (r) => ({
    leadId: r.leadId, name: r.name, email: r.email, linkedinUrl: r.linkedinUrl, program: r.program,
    matFunnel: r.matFunnel, status: r.status, error: r.error, outcomesCategory: r.outcomesCategory,
    currentUgYear: r.currentUgYear, currentQualificationNotes: r.currentQualificationNotes,
    createdAt: r.createdAt, ...(r.status === 'ready' ? r.final : blank),
  });
  const writes = new Map();
  const failedOnce = new Set();

  async function check() {
    await sleep(250 + Math.random() * 450);
    if (auth.get() !== CONFIG.MOCK_PASSCODE) throw unauthorized();
  }
  function advance() {
    const now = Date.now();
    for (const r of rows) {
      if (!r.readyAt || now < r.readyAt) continue;
      if (r.status === 'queued') { r.status = 'processing'; r.readyAt = now + 20_000; }
      else if (r.status === 'processing') { r.status = 'ready'; r.readyAt = 0; }
    }
  }
  const find = (id) => rows.find((x) => x.leadId === id && !x.gone);

  return {
    async meta() {
      await check();
      return { ok: true, ...CONFIG.FALLBACK,
        categories: ['High', 'Medium', 'Lower Medium', 'Low', 'Very High', 'Upper Medium'] };
    },
    async leads() {
      await check();
      advance();
      return rows.filter((r) => !r.gone).map(view);
    },
    async writeback(p) {
      await check();
      if (writes.has(p.requestId)) return writes.get(p.requestId);
      if (p.leadId === 'MOCK-1004' && !failedOnce.has(p.leadId)) {
        failedOnce.add(p.leadId);
        throw new ApiError('server', 'SuperLeap returned 502 Bad Gateway (simulated).', { status: 502 });
      }
      const r = find(p.leadId);
      if (!r) throw new ApiError('rejected', 'Lead not found.', { status: 404 });
      if (!p.dryRun) r.gone = true;
      const res = { ok: true, updated: Object.keys(p.changes), dryRun: !!p.dryRun };
      writes.set(p.requestId, res);
      return res;
    },
    async move(p) {
      await check();
      const r = find(p.leadId);
      if (!r) throw new ApiError('rejected', 'Lead not found.', { status: 404 });
      if (!p.dryRun) r.gone = true;
      return { ok: true, dryRun: !!p.dryRun };
    },
    async retry(p) {
      await check();
      const r = find(p.leadId);
      if (!r) throw new ApiError('rejected', 'Lead not found.', { status: 404 });
      r.status = 'queued'; r.error = ''; r.readyAt = Date.now() + 15_000;
      return { ok: true };
    },
  };
})();
