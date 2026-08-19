'use strict';

const express = require('express');
const { google } = require('googleapis');

const app = express();
const router = express.Router();
app.use(express.json({ limit: '256kb' }));

// ---------------------------------------------------------------------------
// CONFIG
// ---------------------------------------------------------------------------
const SHEET_ID = process.env.SHEET_ID || '16qnJ842lFAo-4FVhloipJMFdCs7Spc2hFgoWnVGwVUs';
const TAB = process.env.SHEET_TAB || 'Apps 2.0';
const ACCESS_PIN = process.env.ACCESS_PIN || '';
const PORT = process.env.PORT || 3000;

// WATI (optional). Without these the chase view still works from the sheet;
// the reply lookup simply reports COULD NOT VERIFY.
const WATI_BASE = (process.env.WATI_BASE_URL || '').replace(/\/+$/, '');
const WATI_TOKEN = process.env.WATI_TOKEN || '';
const WATI_ENABLED = !!(WATI_BASE && WATI_TOKEN);

// Apps 2.0 column layout (0-indexed) — MUST match the sheet. Do not reorder.
// V and W are appended by this app; nothing before them moves.
const COL = {
  date: 0, ref: 1, name: 2, number: 3, campaign: 4, handler: 5, platform: 6,
  appointment: 7, time: 8, answered: 9, status: 10, notes: 11,
  cbna1: 12, resp1: 13, cbna2: 14, resp2: 15, cbna3: 16, resp3: 17,
  cbna4: 18, resp4: 19, cbna5: 20,
  outcome: 21,        // V  Chase Outcome   (added by Callback Desk)
  outcomeAt: 22       // W  Outcome Updated (added by Callback Desk)
};
const A1 = 'ABCDEFGHIJKLMNOPQRSTUVW'.split('');
const READ_RANGE = `'${TAB}'!A1:W`;
const HEADER_ROWS = 1;

// Terminal outcomes close a chase. Anything else keeps it on the board.
const OPEN_OUTCOME = ['', 'Still chasing'];

// ---------------------------------------------------------------------------
// AUTH
// ---------------------------------------------------------------------------
function credentials() {
  let raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!raw && process.env.GOOGLE_SERVICE_ACCOUNT_B64) {
    raw = Buffer.from(process.env.GOOGLE_SERVICE_ACCOUNT_B64, 'base64').toString('utf8');
  }
  if (!raw) throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON (or _B64) not set');
  const parsed = JSON.parse(raw);
  if (parsed.private_key) parsed.private_key = parsed.private_key.replace(/\\n/g, '\n');
  return parsed;
}

let sheetsClient = null;
async function sheets() {
  if (sheetsClient) return sheetsClient;
  const auth = new google.auth.GoogleAuth({
    credentials: credentials(),
    scopes: ['https://www.googleapis.com/auth/spreadsheets']
  });
  sheetsClient = google.sheets({ version: 'v4', auth: await auth.getClient() });
  return sheetsClient;
}

router.use('/api', (req, res, next) => {
  if (!ACCESS_PIN) return next();
  if (req.path === '/health' || req.path === '/config') return next();
  if ((req.get('x-desk-pin') || '') === ACCESS_PIN) return next();
  return res.status(401).json({ error: 'PIN required' });
});

// ---------------------------------------------------------------------------
// PARSING
// ---------------------------------------------------------------------------
const MONTHS = { jan:1,feb:2,mar:3,apr:4,may:5,jun:6,jul:7,aug:8,sep:9,oct:10,nov:11,dec:12 };
function pad(n) { return String(n).padStart(2, '0'); }

function normDate(v) {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  if (!s) return null;
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  m = s.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})/);
  if (m) return `${m[3].length === 2 ? '20' + m[3] : m[3]}-${pad(m[2])}-${pad(m[1])}`;
  m = s.match(/^(\d{1,2})\s+([A-Za-z]{3,})\.?,?\s+(\d{2,4})/);
  if (m && MONTHS[m[2].slice(0,3).toLowerCase()])
    return `${m[3].length === 2 ? '20' + m[3] : m[3]}-${pad(MONTHS[m[2].slice(0,3).toLowerCase()])}-${pad(m[1])}`;
  m = s.match(/^([A-Za-z]{3,})\.?\s+(\d{1,2}),?\s+(\d{2,4})/);
  if (m && MONTHS[m[1].slice(0,3).toLowerCase()])
    return `${m[3].length === 2 ? '20' + m[3] : m[3]}-${pad(MONTHS[m[1].slice(0,3).toLowerCase()])}-${pad(m[2])}`;
  if (/^\d{5}$/.test(s)) {
    const d = new Date(Date.UTC(1899, 11, 30) + Number(s) * 86400000);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth()+1)}-${pad(d.getUTCDate())}`;
  }
  return null;
}

function normTime(v) {
  if (v === null || v === undefined) return null;
  let s = String(v).trim().toLowerCase();
  if (!s) return null;
  if (/^0?\.\d+$/.test(s)) {
    const mins = Math.round(Number(s) * 1440);
    return `${pad(Math.floor(mins/60))}:${pad(mins%60)}`;
  }
  const pm = /p\.?m/.test(s), am = /a\.?m/.test(s);
  s = s.replace(/[^\d:.]/g, '');
  let h = null, mi = 0, m;
  if ((m = s.match(/^(\d{1,2})[:.](\d{2})/))) { h = +m[1]; mi = +m[2]; }
  else if (/^\d{4}$/.test(s)) { h = +s.slice(0,2); mi = +s.slice(2); }
  else if (/^\d{1,2}$/.test(s)) { h = +s; }
  if (h === null || isNaN(h)) return null;
  if (pm && h < 12) h += 12;
  if (am && h === 12) h = 0;
  if (h > 23 || mi > 59) return null;
  return `${pad(h)}:${pad(mi)}`;
}

function londonToday() {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone:'Europe/London', year:'numeric', month:'2-digit', day:'2-digit' }).formatToParts(new Date());
  const g = t => p.find(x => x.type === t).value;
  return `${g('year')}-${g('month')}-${g('day')}`;
}
function londonNowHM() {
  return new Intl.DateTimeFormat('en-GB', { timeZone:'Europe/London', hour:'2-digit', minute:'2-digit', hour12:false }).format(new Date());
}
function shiftDays(iso, n) {
  const p = iso.split('-');
  const d = new Date(Date.UTC(+p[0], +p[1]-1, +p[2]));
  d.setUTCDate(d.getUTCDate() + n);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth()+1)}-${pad(d.getUTCDate())}`;
}

// Write dates/times back in whatever shape the row already uses, so the sheet
// stays internally consistent rather than gaining a second format.
const MONNAMES = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
function formatDateLike(sample, iso) {
  const p = iso.split('-');
  const s = String(sample || '').trim();
  if (/^\d{4}-\d{1,2}-\d{1,2}/.test(s)) return iso;
  if (/^\d{1,2}\s+[A-Za-z]{3,}/.test(s)) return `${+p[2]} ${MONNAMES[+p[1] - 1]} ${p[0]}`;
  if (/^[A-Za-z]{3,}\.?\s+\d{1,2}/.test(s)) return `${MONNAMES[+p[1] - 1]} ${+p[2]}, ${p[0]}`;
  if (/^\d{1,2}[.]\d{1,2}[.]\d{2,4}/.test(s)) return `${p[2]}.${p[1]}.${p[0]}`;
  return `${p[2]}/${p[1]}/${p[0]}`;               // UK default
}
function formatTimeLike(sample, hm) {
  const s = String(sample || '').trim().toLowerCase();
  const [H, M] = hm.split(':').map(Number);
  if (/[ap]\.?m/.test(s)) {
    const h12 = H % 12 === 0 ? 12 : H % 12;
    const suffix = H < 12 ? 'am' : 'pm';
    const spaced = / [ap]/.test(s) ? ' ' : '';
    return `${h12}:${pad(M)}${spaced}${suffix}`;
  }
  return `${pad(H)}:${pad(M)}`;
}

function cell(row, i) { return (row[i] === undefined || row[i] === null) ? '' : String(row[i]).trim(); }
function digits(s) { return String(s || '').replace(/\D/g, '').replace(/^44/, '').replace(/^0/, ''); }

function shapeRow(row, idx) {
  const chase = [
    { n:1, sent: cell(row, COL.cbna1), reply: cell(row, COL.resp1) },
    { n:2, sent: cell(row, COL.cbna2), reply: cell(row, COL.resp2) },
    { n:3, sent: cell(row, COL.cbna3), reply: cell(row, COL.resp3) },
    { n:4, sent: cell(row, COL.cbna4), reply: cell(row, COL.resp4) },
    { n:5, sent: cell(row, COL.cbna5), reply: '' }
  ];
  const sent = chase.filter(c => c.sent);
  return {
    row: idx + 1,
    date: cell(row, COL.date),
    ref: cell(row, COL.ref),
    name: cell(row, COL.name),
    number: cell(row, COL.number),
    campaign: cell(row, COL.campaign),
    handler: cell(row, COL.handler),
    platform: cell(row, COL.platform),
    appointmentRaw: cell(row, COL.appointment),
    timeRaw: cell(row, COL.time),
    appointment: normDate(cell(row, COL.appointment)),
    time: normTime(cell(row, COL.time)),
    answered: cell(row, COL.answered),
    status: cell(row, COL.status),
    notes: cell(row, COL.notes),
    outcome: cell(row, COL.outcome),
    outcomeAt: cell(row, COL.outcomeAt),
    chase: chase.filter(c => c.sent || c.reply),
    chaseStage: sent.length,
    lastChase: sent.length ? normDate(sent[sent.length - 1].sent) : null,
    sheetReplied: chase.some(c => c.reply)
  };
}

async function readAll() {
  const api = await sheets();
  const res = await api.spreadsheets.values.get({
    spreadsheetId: SHEET_ID, range: READ_RANGE,
    valueRenderOption: 'FORMATTED_VALUE', dateTimeRenderOption: 'FORMATTED_STRING'
  });
  return (res.data.values || []).slice(HEADER_ROWS)
    .map((r, i) => shapeRow(r, i + HEADER_ROWS))
    .filter(r => r.name || r.number);
}

async function verifyRow(rowNum, expectNumber, expectName) {
  const api = await sheets();
  const res = await api.spreadsheets.values.get({
    spreadsheetId: SHEET_ID, range: `'${TAB}'!A${rowNum}:W${rowNum}`, valueRenderOption: 'FORMATTED_VALUE'
  });
  const row = (res.data.values || [[]])[0] || [];
  const numOk = expectNumber ? digits(cell(row, COL.number)) === digits(expectNumber) : true;
  const nameOk = expectName ? cell(row, COL.name).toLowerCase() === String(expectName).toLowerCase() : true;
  if (!numOk || !nameOk) {
    const err = new Error(`Row ${rowNum} no longer matches (sheet has "${cell(row, COL.name)}" / ${cell(row, COL.number)}). Refresh and retry.`);
    err.code = 'ROW_DRIFT';
    throw err;
  }
  return shapeRow(row, rowNum - 1);
}

async function writeCells(rowNum, pairs) {
  const api = await sheets();
  await api.spreadsheets.values.batchUpdate({
    spreadsheetId: SHEET_ID,
    requestBody: {
      valueInputOption: 'USER_ENTERED',
      data: pairs.map(p => ({ range: `'${TAB}'!${A1[p[0]]}${rowNum}`, values: [[p[1]]] }))
    }
  });
}

function fail(res, e) {
  const status = e.code === 'ROW_DRIFT' ? 409 : 500;
  console.error('[error]', e.message);
  res.status(status).json({ error: e.message });
}

// ---------------------------------------------------------------------------
// WATI
// ---------------------------------------------------------------------------
const watiCache = new Map(); // digits -> { at, data }
const WATI_TTL = 30 * 60 * 1000;

async function watiMessages(number) {
  if (!WATI_ENABLED) {
    return { configured: false, note: 'COULD NOT VERIFY — WATI_BASE_URL / WATI_TOKEN not set' };
  }
  const key = digits(number);
  const hit = watiCache.get(key);
  if (hit && Date.now() - hit.at < WATI_TTL) return hit.data;

  const wa = '44' + key;
  const url = `${WATI_BASE}/api/v1/getMessages/${wa}?pageSize=60&pageNumber=1`;
  const r = await fetch(url, {
    headers: { Authorization: WATI_TOKEN.startsWith('Bearer') ? WATI_TOKEN : 'Bearer ' + WATI_TOKEN }
  });
  if (!r.ok) {
    const data = { configured: true, ok: false, note: `COULD NOT VERIFY — WATI returned HTTP ${r.status}` };
    watiCache.set(key, { at: Date.now(), data });
    return data;
  }
  const body = await r.json();
  // WATI nests the list differently across tenants; probe rather than assume.
  const list = body?.messages?.items || body?.result?.messages?.items || body?.items || body?.messages || [];
  const msgs = (Array.isArray(list) ? list : []).map(m => ({
    inbound: m.eventType === 'message' ? (m.owner === false) : (m.owner === false),
    owner: m.owner,
    text: m.text || m.data || '',
    time: m.created || m.timestamp || m.createdAt || ''
  }));
  const inbound = msgs.filter(m => m.owner === false && m.text);
  inbound.sort((a, b) => String(b.time).localeCompare(String(a.time)));
  const data = {
    configured: true, ok: true,
    total: msgs.length,
    inboundCount: inbound.length,
    lastInbound: inbound[0] ? { text: String(inbound[0].text).slice(0, 300), time: inbound[0].time } : null
  };
  watiCache.set(key, { at: Date.now(), data });
  return data;
}

// ---------------------------------------------------------------------------
// STATS
// ---------------------------------------------------------------------------
function bucket(rows) {
  let yes = 0, no = 0, blank = 0;
  rows.forEach(r => {
    const a = r.answered.toLowerCase();
    if (a === 'yes' || a === 'y') yes++;
    else if (a === 'no' || a === 'n') no++;
    else blank++;
  });
  const dispositioned = yes + no;
  const total = dispositioned + blank;
  return {
    yes, no, blank, total, dispositioned,
    answerRate: dispositioned ? Math.round((yes / dispositioned) * 100) : null,
    dispositionRate: total ? Math.round((dispositioned / total) * 100) : null
  };
}

function groupBy(rows, key) {
  const map = {};
  rows.forEach(r => {
    const k = (r[key] || '(blank)').trim() || '(blank)';
    (map[k] = map[k] || []).push(r);
  });
  return Object.keys(map).sort().map(k => Object.assign({ key: k }, bucket(map[k])));
}

// ---------------------------------------------------------------------------
// ROUTES
// ---------------------------------------------------------------------------
router.get('/api/health', async (req, res) => {
  const out = { service:'callback-desk', sheetId:SHEET_ID, tab:TAB, pinRequired:!!ACCESS_PIN, wati: WATI_ENABLED ? 'configured' : 'COULD NOT VERIFY — not configured' };
  try {
    const api = await sheets();
    const meta = await api.spreadsheets.get({ spreadsheetId: SHEET_ID, fields:'properties.title,sheets.properties.title' });
    out.title = meta.data.properties.title;
    out.tabFound = meta.data.sheets.some(s => s.properties.title === TAB);
    out.sheets = out.tabFound ? 'OK' : `COULD NOT VERIFY — tab "${TAB}" not present`;
  } catch (e) { out.sheets = 'COULD NOT VERIFY — ' + e.message; }
  res.json(out);
});

router.get('/api/config', (req, res) => {
  res.json({ pinRequired: !!ACCESS_PIN, tab: TAB, watiEnabled: WATI_ENABLED });
});

router.get('/api/callbacks', async (req, res) => {
  try {
    const all = await readAll();
    const today = londonToday();
    const tomorrow = shiftDays(today, 1);
    const todays = all.filter(r => r.appointment === today)
      .sort((a, b) => (a.time || '99:99').localeCompare(b.time || '99:99'));
    const tomorrows = all.filter(r => r.appointment === tomorrow)
      .sort((a, b) => (a.time || '99:99').localeCompare(b.time || '99:99'));
    const outstanding = all.filter(r => r.appointment && r.appointment < today && !r.answered)
      .sort((a, b) => (b.appointment + (b.time || '')).localeCompare(a.appointment + (a.time || '')));
    const unparsed = all.filter(r => r.appointmentRaw && !r.appointment)
      .map(r => ({ row:r.row, name:r.name, appointmentRaw:r.appointmentRaw, timeRaw:r.timeRaw }));

    res.json({
      today, serverTime: londonNowHM(),
      callbacks: todays,
      tomorrow,
      tomorrows,
      stats: bucket(todays),
      outstanding: outstanding.slice(0, 200),
      outstandingTotal: outstanding.length,
      unparsed, totalRows: all.length
    });
  } catch (e) { fail(res, e); }
});

router.get('/api/stats', async (req, res) => {
  try {
    const all = await readAll();
    const today = londonToday();
    const dated = all.filter(r => r.appointment && r.appointment <= today);
    const inRange = (from) => dated.filter(r => r.appointment >= from);

    const day = dated.filter(r => r.appointment === today);
    const week = inRange(shiftDays(today, -6));
    const month = inRange(shiftDays(today, -29));

    const series = [];
    for (let i = 13; i >= 0; i--) {
      const d = shiftDays(today, -i);
      series.push(Object.assign({ date: d }, bucket(dated.filter(r => r.appointment === d))));
    }

    const scope = req.query.range === 'day' ? day : req.query.range === 'week' ? week : month;
    res.json({
      today,
      day: bucket(day), week: bucket(week), month: bucket(month),
      series,
      byCampaign: groupBy(scope, 'campaign'),
      byHandler: groupBy(scope, 'handler'),
      range: req.query.range || 'month'
    });
  } catch (e) { fail(res, e); }
});

router.get('/api/chase', async (req, res) => {
  try {
    const all = await readAll();
    const today = londonToday();
    const rows = all.filter(r => {
      const a = r.answered.toLowerCase();
      return (a === 'no' || a === 'n') && (r.chaseStage > 0 || r.appointment);
    }).map(r => {
      const days = r.lastChase ? Math.round((Date.parse(today) - Date.parse(r.lastChase)) / 86400000) : null;
      return Object.assign({}, r, {
        daysSinceChase: days,
        exhausted: r.chaseStage >= 5,
        open: OPEN_OUTCOME.indexOf(r.outcome) !== -1
      });
    });
    const open = rows.filter(r => r.open);
    open.sort((a, b) => (b.chaseStage - a.chaseStage) || String(b.appointment).localeCompare(String(a.appointment)));
    const closed = rows.filter(r => !r.open)
      .sort((a, b) => String(b.outcomeAt || b.appointment).localeCompare(String(a.outcomeAt || a.appointment)));

    res.json({
      today, watiEnabled: WATI_ENABLED,
      open, closed: closed.slice(0, 100),
      counts: {
        open: open.length,
        exhausted: open.filter(r => r.exhausted).length,
        repliedInSheet: open.filter(r => r.sheetReplied).length,
        closed: rows.length - open.length
      }
    });
  } catch (e) { fail(res, e); }
});

router.post('/api/outcome', async (req, res) => {
  try {
    const { row, number, name, outcome, agent } = req.body || {};
    if (!row) return res.status(400).json({ error: 'row required' });
    const current = await verifyRow(row, number, name);
    const val = String(outcome || '').trim();
    const stamp = `${londonToday()} ${londonNowHM()}${agent ? ' · ' + agent : ''}`;
    const pairs = [[COL.outcome, val], [COL.outcomeAt, val ? stamp : '']];
    if (agent && val) {
      const line = `[${londonNowHM()} ${londonToday().slice(8)}/${londonToday().slice(5,7)} · ${agent}] Chase outcome: ${val}`;
      pairs.push([COL.notes, current.notes ? current.notes + '\n' + line : line]);
    }
    await writeCells(row, pairs);
    res.json({ ok: true, outcome: val, outcomeAt: stamp });
  } catch (e) { fail(res, e); }
});

router.post('/api/wati/check', async (req, res) => {
  try {
    const { number } = req.body || {};
    if (!number) return res.status(400).json({ error: 'number required' });
    res.json(await watiMessages(number));
  } catch (e) { fail(res, e); }
});


// Rebooking: move the slot rather than dispositioning it. The row keeps its
// identity, chase history and notes; only Appointment and Time move, and the
// move is logged so the original miss is not erased.
router.post('/api/rebook', async (req, res) => {
  try {
    const { row, number, name, date, time, agent, reason } = req.body || {};
    if (!row) return res.status(400).json({ error: 'row required' });
    const iso = normDate(date);
    const hm = normTime(time);
    if (!iso) return res.status(400).json({ error: `Could not read "${date}" as a date` });
    if (!hm) return res.status(400).json({ error: `Could not read "${time}" as a time` });

    const current = await verifyRow(row, number, name);
    const newDate = formatDateLike(current.appointmentRaw, iso);
    const newTime = formatTimeLike(current.timeRaw, hm);

    const from = `${current.appointmentRaw || '?'} ${current.timeRaw || ''}`.trim();
    const line = `[${londonNowHM()} ${londonToday().slice(8)}/${londonToday().slice(5, 7)}`
      + `${agent ? ' \u00B7 ' + agent : ''}] Rebooked from ${from} to ${newDate} ${newTime}`
      + `${reason ? ' \u2014 ' + reason : ''}`;

    const pairs = [
      [COL.appointment, newDate],
      [COL.time, newTime],
      [COL.notes, current.notes ? current.notes + '\n' + line : line]
    ];
    // A rebooked slot has not been answered or missed yet — clear any stale
    // disposition so the new slot asks the question fresh.
    if (current.answered) pairs.push([COL.answered, '']);

    await writeCells(row, pairs);
    res.json({ ok: true, appointment: newDate, time: newTime, iso, hm, sameDay: iso === londonToday() });
  } catch (e) { fail(res, e); }
});

router.post('/api/disposition', async (req, res) => {
  try {
    const { row, number, name, answer, agent } = req.body || {};
    if (!row) return res.status(400).json({ error: 'row required' });
    const val = String(answer || '').trim().toLowerCase();
    if (val !== 'yes' && val !== 'no') return res.status(400).json({ error: 'answer must be Yes or No' });
    const current = await verifyRow(row, number, name);
    const written = val === 'yes' ? 'Yes' : 'No';
    const pairs = [[COL.answered, written]];
    if (agent) {
      const line = `[${londonNowHM()} ${londonToday().slice(8)}/${londonToday().slice(5,7)} · ${agent}] Marked ${written}`;
      pairs.push([COL.notes, current.notes ? current.notes + '\n' + line : line]);
    }
    await writeCells(row, pairs);
    res.json({ ok: true, answered: written, chaseStarted: written === 'No' });
  } catch (e) { fail(res, e); }
});

router.post('/api/status', async (req, res) => {
  try {
    const { row, number, name, status } = req.body || {};
    if (!row) return res.status(400).json({ error: 'row required' });
    await verifyRow(row, number, name);
    await writeCells(row, [[COL.status, String(status || '').trim()]]);
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});

router.post('/api/note', async (req, res) => {
  try {
    const { row, number, name, note, agent } = req.body || {};
    if (!row) return res.status(400).json({ error: 'row required' });
    const text = String(note || '').trim();
    if (!text) return res.status(400).json({ error: 'note is empty' });
    const current = await verifyRow(row, number, name);
    const d = londonToday();
    const line = `[${londonNowHM()} ${d.slice(8)}/${d.slice(5,7)}${agent ? ' · ' + agent : ''}] ${text}`;
    const notes = current.notes ? current.notes + '\n' + line : line;
    await writeCells(row, [[COL.notes, notes]]);
    res.json({ ok: true, notes });
  } catch (e) { fail(res, e); }
});


// Mount at root (local server) and at the Netlify function path, so the same
// router serves both without a rewrite depending on how the path arrives.
app.use('/', router);
app.use('/.netlify/functions/api', router);

module.exports = { app, PORT };
