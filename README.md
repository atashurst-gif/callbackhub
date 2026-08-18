# Callback Desk

Browser console for today's callbacks on the **Apps 2.0** tracker
(`16qnJ842lFAo-4FVhloipJMFdCs7Spc2hFgoWnVGwVUs`, tab `Apps 2.0`).

Reads and writes the live sheet — no copy, no cache, no local database.

## What it does

- Pulls every row where **Appointment (col H)** is today, sorted by **Time (col I)**, onto a
  time spine with a live NOW marker.
- At the due minute: card turns red and pulses, tab title flashes, favicon turns red,
  a beep fires every 20s, and a desktop notification pops.
- A disposition prompt opens automatically and can only be cleared with **Yes**, **No**,
  or an explicit **5-minute snooze**. No silent skipping.
- **No** writes `No` to **Answered (col J)** — the exact cell the poller reads to start
  the CBNA chase in WATI. **Yes** writes `Yes` and stops it.
- Per-client drawer: number as click-to-call, campaign, handler, existing notes,
  CBNA1–5 chase history with replies, note box, status box.
- Notes append to **col L** timestamped and stamped with the agent's name — never overwrite.
- Red banner counts every past-dated row with a blank Answered cell, listed underneath
  so the backlog gets cleared rather than buried.
- Rows whose Appointment cell can't be read as a date are listed separately rather than
  dropped silently.

## Columns touched

| Written | Column |
|---|---|
| Answered | J |
| Status | K |
| Notes | L (append only) |
| ReGen Handler | F (via `/api/handler`) |

Everything else is read-only. Column order is hard-coded in `COL` in `server.js` —
if the sheet is ever reordered, that object is the only thing to change.

Every write re-reads the target row first and aborts with a 409 if the Name/Number no
longer match, so the poller's purge function deleting rows can't cause a mis-write.

## Deploy (Railway)

```bash
railway status 2>&1 | grep -E "Project|Service"
```

Then set the variables:

- `GOOGLE_SERVICE_ACCOUNT_JSON` — the full `ukdt-automation@ukdt-automation-service.iam.gserviceaccount.com` key JSON, one line
- `SHEET_ID` — optional, defaults to Apps 2.0
- `SHEET_TAB` — optional, defaults to `Apps 2.0`
- `ACCESS_PIN` — optional; set it and the desk asks for a PIN before loading
- `PORT` — Railway sets this

The sheet must already be shared with that service account as **Editor**. It is, because
the poller writes to it — but check sharing first if a 403 appears.

## Local run

```bash
npm install
GOOGLE_SERVICE_ACCOUNT_JSON="$(cat key.json | tr -d '\n')" node server.js
# http://localhost:3000
```

## Test list

1. `GET /api/health` → `"sheets":"OK"`, `"tabFound":true`. Anything else and it will say
   `COULD NOT VERIFY` with the reason — it never fakes a pass.
2. Open the URL, enter a name → today's bookings appear in time order with the NOW line
   sitting between the last past slot and the next future one.
3. Change one row's Time in the sheet to two minutes ahead → within 30s it re-sorts.
   At the due minute: card pulses red, tab flashes, beep, prompt opens.
4. Click **No** → sheet col J shows `No`, col L gains `[HH:MM DD/MM · name] Marked No`.
   Poller picks it up on its next cycle and fires CBNA1.
5. Click **Yes** on another → col J shows `Yes`, drawer opens for the status.
6. Add a note → appended on a new line in col L, existing note text untouched.
7. Delete a row above a live one in the sheet, then disposition the live one → 409 and
   "Row … no longer matches. Refresh and retry." rather than writing to the wrong client.
8. Switch to another tab with one due → tab title alternates and the favicon goes red.
