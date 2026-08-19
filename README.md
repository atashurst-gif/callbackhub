# Callback Desk

Browser console over the **Apps 2.0** tracker
(`16qnJ842lFAo-4FVhloipJMFdCs7Spc2hFgoWnVGwVUs`, tab `Apps 2.0`).
Reads and writes the live sheet. No copy, no cache, no second database.

Three tabs: **Desk**, **Chase**, **Performance**. Light and dark themes, remembered per browser.

## Desk

Everything on one screen, three columns, no scrolling between them:

- **Needs answering** — due now, plus every past-dated row with a blank Answered cell
- **Coming up** — the rest of today, nearest first
- **Done today** — dispositioned, with the Yes/No chip

At the due minute: row pulses, tab title flashes, favicon goes red, beep every 20s,
desktop notification, and a prompt opens that clears only with **Yes**, **No**, or an
explicit 5-minute snooze.

The header carries the live answer rate for today with a yes/no/not-set bar underneath.

## Chase

Every row marked **No** that has no outcome recorded. Four tiles: open chases, chase
exhausted (all 5 CBNAs fired), replied, closed. The table shows stage `n/5`, days since
the last CBNA, and whether a Response cell is filled.

The fix for leads going quiet is **Chase outcome (col V)**. A No stays on this tab until
someone sets one of:

`Still chasing` · `Reached — booked again` · `Reached — not proceeding` ·
`Wrong number` · `Gave up — no contact`

`Still chasing` and blank both count as open. Anything else closes it. Nothing falls off
by going quiet — it falls off when a person decides it should.

### WATI reply lookup (optional)

Set `WATI_BASE_URL` and `WATI_TOKEN` and each chase row gets a **Check WATI** button that
pulls the message history for that number and reports the last inbound message, or
"never replied". This is the truth check — it doesn't depend on the Zapier Response-column
pull having worked.

Results cache for 30 minutes per number and only fire on click, so this cannot repeat the
29,000-calls-a-day quota problem.

Without those vars the tab still works from the sheet columns and says
`COULD NOT VERIFY — not configured` rather than pretending.

## Performance

Answer rate for today, last 7 days, last 30 days, plus disposition compliance (how many
past callbacks still have no Yes/No). A 14-day stacked bar chart, and breakdowns by
campaign and by handler.

Answer rate = Yes ÷ (Yes + No). Disposition rate = (Yes + No) ÷ total.

## Columns

| Written | Column | Note |
|---|---|---|
| Answered | J | `No` starts the CBNA chase |
| Status | K | |
| Notes | L | append only, timestamped and initialled |
| Chase Outcome | **V** | new — added by this app |
| Outcome Updated | **W** | new — added by this app |

V and W are appended after CBNA5. Nothing before them moves, so the poller's index-based
reads and writes are unaffected. Put headers in `V1` and `W1` before first use.

Every write re-reads the target row and aborts with a 409 if Name/Number no longer match,
so the purge function deleting rows can't cause a mis-write.

## Run it

The service account key can be supplied either way — raw JSON or the base64 form already
on the poller:

```bash
GOOGLE_SERVICE_ACCOUNT_B64="<same value as on w0-poller>" node server.js
```

Other vars: `SHEET_ID`, `SHEET_TAB`, `ACCESS_PIN`, `WATI_BASE_URL`, `WATI_TOKEN`, `PORT`.

## Test list

1. `/api/health` → `"sheets":"OK"`, `"tabFound":true`.
2. Desk loads with three populated columns; the header answer rate matches the counts.
3. Toggle light/dark; reload — the choice sticks.
4. Set one row's Time two minutes ahead → at the due minute it pulses, the tab flashes,
   and the prompt opens. Snooze it; it returns in five.
5. Click **No** → col J shows `No`, col L gains a stamped line, the row appears on Chase.
6. On Chase, set an outcome → col V and W fill, the row leaves the open list.
7. Performance → today's tile matches the header; the 14-day bars have no gaps where
   there were bookings.
8. With WATI vars set, **Check WATI** on one row returns a last-reply date or
   "never replied". Without them it says not configured.
