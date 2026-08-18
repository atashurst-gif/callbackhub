'use strict';

const express = require('express');
const path = require('path');
const { google } = require('googleapis');

const app = express();
app.use(express.json({ limit: '256kb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ---------------------------------------------------------------------------
// CONFIG
// ---------------------------------------------------------------------------
const SHEET_ID = process.env.SHEET_ID || '16qnJ842lFAo-4FVhloipJMFdCs7Spc2hFgoWnVGwVUs';
const TAB = process.env.SHEET_TAB || 'Apps 2.0';
const ACCESS_PIN = process.env.ACCESS_PIN || '';
const PORT = process.env.PORT || 3000;

// Apps 2.0 column layout (0-indexed) — MUST match the sheet. Do not reorder.
const COL = {
  date: 0,        // A
  ref: 1,         // B  TL Reference
  name: 2,        // C
  number: 3,      // D
  campaign: 4,    // E
  handler: 5,     // F  ReGen Handler
  platform: 6,    // G
  appointment: 7, // H
  time: 8,        // I
  answered: 9,    // J  <- CBNA trigger ("No")
  status: 10,     // K
  notes: 11,      // L
  cbna1: 12,      // M
  resp1: 13,      // N
  cbna2: 14,      // O
  resp2: 15,      // P
  cbna3: 16,      // Q
  resp3: 17,      // R
  cbna4: 18,      // S
  resp4: 19,      // T
  cbna5: 20       // U (no Response5 on this sheet)
};
const A1 = ['A','B','C','D','E','F','G','H','I','J','K','L','M','N','O','P','Q','R','S','T','U'];
const READ_RANGE = `'${TAB}'!A1:U`;
const HEADER_ROWS = 1; // row 1 is the header

// ---------------------------------------------------------------------------
// AUTH
// ---------------------------------------------------------------------------
function credentials() {
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!raw) throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON not set');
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

// ---------------------------------------------------------------------------
// PIN GATE
// ---------------------------------------------------------------------------
app.use('/api', (req, res, next) => {
  if (!ACCESS_PIN) return next();
  if (req.path === '/health' || req.path === '/config') return next();
  if ((req.get('x-desk-pin') || '') === ACCESS_PIN) return next();
  return res.status(401).json({ error: 'PIN required' });
});

// ---------------------------------------------------------------------------
// HELPERS
// ---------------------------------------------------------------------------
const MONTHS = { jan:1,feb:2,mar:3,apr:4,may:5,jun:6,jul:7,aug:8,sep:9,oct:10,nov:11,dec:12 };

// Returns 'YYYY-MM-DD' or null. Handles DD/MM/YYYY, D/M/YY, YYYY-MM-DD,
// "17 Aug 2026", "Aug 17 2026", and Google serial numbers.
function normDate(v) {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  if (!s) return null;

  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;

  m = s.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})/);
  if (m) {
    let y = m[3].length === 2 ? '20' + m[3] : m[3];
    return `${y}-${pad(m[2])}-${pad(m[1])}`; // UK order: day first
  }

  m = s.match(/^(\d{1,2})\s+([A-Za-z]{3,})\.?\s+(\d{2,4})/);
  if (m && MONTHS[m[2].slice(0, 3).toLowerCase()]) {
    let y = m[3].length === 2 ? '20' + m[3] : m[3];
    return `${y}-${pad(MONTHS[m[2].slice(0, 3).toLowerCase()])}-${pad(m[1])}`;
  }

  m = s.match(/^([A-Za-z]{3,})\.?\s+(\d{1,2}),?\s+(\d{2,4})/);
  if (m && MONTHS[m[1].slice(0, 3).toLowerCase()]) {
    let y = m[3].length === 2 ? '20' + m[3] : m[3];
    return `${y}-${pad(MONTHS[m[1].slice(0, 3).toLowerCase()])}-${pad(m[2])}`;
  }

  if (/^\d{5}$/.test(s)) { // Google serial date
    const d = new Date(Date.UTC(1899, 11, 30) + Number(s) * 86400000);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  }
  return null;
}

// Returns 'HH:MM' (24h) or null. Handles 14:30, 2:30pm, 1430, 14.30, "2 pm".
function normTime(v) {
  if (v === null || v === undefined) return null;
  let s = String(v).trim().toLowerCase();
  if (!s) return null;

  if (/^0?\.\d+$/.test(s)) { // Google serial time fraction
    const mins = Math.round(Number(s) * 1440);
    return `${pad(Math.floor(mins / 60))}:${pad(mins % 60)}`;
  }

  const pm = /p\.?m/.test(s);
  const am = /a\.?m/.test(s);
  s = s.replace(/[^\d:.]/g, '');

  let h = null, mi = 0;
  let m = s.match(/^(\d{1,2})[:.](\d{2})/);
  if (m) { h = +m[1]; mi = +m[2]; }
  else if (/^\d{4}$/.test(s)) { h = +s.slice(0, 2); mi = +s.slice(2); }
  else if (/^\d{1,2}$/.test(s)) { h = +s; }
  if (h === null || isNaN(h)) return null;

  if (pm && h < 12) h += 12;
  if (am && h === 12) h = 0;
  if (h > 23 || mi > 59) return null;
  return `${pad(h)}:${pad(mi)}`;
}

function pad(n) { return String(n).padStart(2, '0'); }

function londonToday() {
  const p = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date());
  const g = t => p.find(x => x.type === t).value;
  return `${g('year')}-${g('month')}-${g('day')}`;
}

function londonNowHM() {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit', hour12: false
  }).format(new Date());
}

function cell(row, i) { return (row[i] === undefined || row[i] === null) ? '' : String(row[i]).trim(); }

function shapeRow(row, idx) {
  const sheetRow = idx + 1; // 1-indexed sheet row
  return {
    row: sheetRow,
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
    chase: [
      { sent: cell(row, COL.cbna1), reply: cell(row, COL.resp1) },
      { sent: cell(row, COL.cbna2), reply: cell(row, COL.resp2) },
      { sent: cell(row, COL.cbna3), reply: cell(row, COL.resp3) },
      { sent: cell(row, COL.cbna4), reply: cell(row, COL.resp4) },
      { sent: cell(row, COL.cbna5), reply: '' }
    ].filter(c => c.sent || c.reply)
  };
}

async function readAll() {
  const api = await sheets();
  const res = await api.spreadsheets.values.get({
    spreadsheetId: SHEET_ID,
    range: READ_RANGE,
    valueRenderOption: 'FORMATTED_VALUE',
    dateTimeRenderOption: 'FORMATTED_STRING'
  });
  const rows = res.data.values || [];
  return rows.slice(HEADER_ROWS)
    .map((r, i) => shapeRow(r, i + HEADER_ROWS))
    .filter(r => r.name || r.number);
}

// Guard against row drift (the poller's purge function deletes rows).
async function verifyRow(rowNum, expectNumber, expectName) {
  const api = await sheets();
  const res = await api.spreadsheets.values.get({
    spreadsheetId: SHEET_ID,
    range: `'${TAB}'!A${rowNum}:U${rowNum}`,
    valueRenderOption: 'FORMATTED_VALUE'
  });
  const row = (res.data.values || [[]])[0] || [];
  const gotNumber = cell(row, COL.number);
  const gotName = cell(row, COL.name);
  const digits = s => String(s).replace(/\D/g, '').replace(/^44/, '').replace(/^0/, '');
  const numOk = expectNumber ? digits(gotNumber) === digits(expectNumber) : true;
  const nameOk = expectName ? gotName.toLowerCase() === String(expectName).toLowerCase() : true;
  if (!numOk || !nameOk) {
    const err = new Error(`Row ${rowNum} no longer matches (sheet has "${gotName}" / ${gotNumber}). Refresh and retry.`);
    err.code = 'ROW_DRIFT';
    throw err;
  }
  return shapeRow(row, rowNum - 1);
}

async function writeCell(rowNum, colIndex, value) {
  const api = await sheets();
  await api.spreadsheets.values.update({
    spreadsheetId: SHEET_ID,
    range: `'${TAB}'!${A1[colIndex]}${rowNum}`,
    valueInputOption: 'USER_ENTERED',
    requestBody: { values: [[value]] }
  });
}

function fail(res, e) {
  const status = e.code === 'ROW_DRIFT' ? 409 : 500;
  console.error('[error]', e.message);
  res.status(status).json({ error: e.message });
}

// ---------------------------------------------------------------------------
// ROUTES
// ---------------------------------------------------------------------------
app.get('/api/health', async (req, res) => {
  const out = { service: 'callback-desk', sheetId: SHEET_ID, tab: TAB, pinRequired: !!ACCESS_PIN };
  try {
    const api = await sheets();
    const meta = await api.spreadsheets.get({ spreadsheetId: SHEET_ID, fields: 'properties.title,sheets.properties.title' });
    out.sheets = 'OK';
    out.title = meta.data.properties.title;
    out.tabFound = meta.data.sheets.some(s => s.properties.title === TAB);
    if (!out.tabFound) out.sheets = `COULD NOT VERIFY — tab "${TAB}" not present`;
  } catch (e) {
    out.sheets = 'COULD NOT VERIFY — ' + e.message;
  }
  res.json(out);
});

app.get('/api/config', (req, res) => {
  res.json({ pinRequired: !!ACCESS_PIN, tab: TAB });
});

app.get('/api/callbacks', async (req, res) => {
  try {
    const all = await readAll();
    const today = londonToday();

    const todays = all.filter(r => r.appointment === today);

    // Anything in the past with a blank Answered — the thing that must never
    // be left sitting there.
    const outstanding = all.filter(r =>
      r.appointment && r.appointment < today && !r.answered
    ).sort((a, b) => (b.appointment + (b.time || '')).localeCompare(a.appointment + (a.time || '')));

    // Undated / unparseable rows so nothing silently disappears from view.
    const unparsed = all.filter(r => r.appointmentRaw && !r.appointment)
      .map(r => ({ row: r.row, name: r.name, appointmentRaw: r.appointmentRaw, timeRaw: r.timeRaw }));

    todays.sort((a, b) => (a.time || '99:99').localeCompare(b.time || '99:99'));

    res.json({
      today,
      serverTime: londonNowHM(),
      callbacks: todays,
      outstanding: outstanding.slice(0, 100),
      outstandingTotal: outstanding.length,
      unparsed,
      totalRows: all.length
    });
  } catch (e) { fail(res, e); }
});

// Disposition: writes Yes/No into column J. "No" is what the poller reads to
// start the CBNA chase in WATI.
app.post('/api/disposition', async (req, res) => {
  try {
    const { row, number, name, answer, agent } = req.body || {};
    if (!row) return res.status(400).json({ error: 'row required' });
    const val = String(answer || '').trim().toLowerCase();
    if (val !== 'yes' && val !== 'no') return res.status(400).json({ error: 'answer must be Yes or No' });

    const current = await verifyRow(row, number, name);
    const written = val === 'yes' ? 'Yes' : 'No';
    await writeCell(row, COL.answered, written);

    if (agent) {
      const stamp = `[${londonNowHM()} ${londonToday().slice(8)}/${londonToday().slice(5, 7)} · ${agent}] Marked ${written}`;
      const notes = current.notes ? `${current.notes}\n${stamp}` : stamp;
      await writeCell(row, COL.notes, notes);
    }
    res.json({ ok: true, answered: written, chaseStarted: written === 'No' });
  } catch (e) { fail(res, e); }
});

app.post('/api/status', async (req, res) => {
  try {
    const { row, number, name, status } = req.body || {};
    if (!row) return res.status(400).json({ error: 'row required' });
    await verifyRow(row, number, name);
    await writeCell(row, COL.status, String(status || '').trim());
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});

app.post('/api/note', async (req, res) => {
  try {
    const { row, number, name, note, agent } = req.body || {};
    if (!row) return res.status(400).json({ error: 'row required' });
    const text = String(note || '').trim();
    if (!text) return res.status(400).json({ error: 'note is empty' });

    const current = await verifyRow(row, number, name);
    const d = londonToday();
    const stamp = `[${londonNowHM()} ${d.slice(8)}/${d.slice(5, 7)}${agent ? ' · ' + agent : ''}]`;
    const line = `${stamp} ${text}`;
    const notes = current.notes ? `${current.notes}\n${line}` : line;
    await writeCell(row, COL.notes, notes);
    res.json({ ok: true, notes });
  } catch (e) { fail(res, e); }
});

app.post('/api/handler', async (req, res) => {
  try {
    const { row, number, name, handler } = req.body || {};
    if (!row) return res.status(400).json({ error: 'row required' });
    await verifyRow(row, number, name);
    await writeCell(row, COL.handler, String(handler || '').trim());
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});

app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.listen(PORT, () => console.log(`callback-desk listening on ${PORT} · sheet ${SHEET_ID} · tab ${TAB}`));
