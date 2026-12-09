# Lead Qualification Console

A static console for Mesa's admissions team. It shows every **PGP** lead in SuperLeap whose Lead Category is empty, with the AI qualification from the LQ automation pre-filled. You review each lead and write three fields back to SuperLeap: Lead Category, Year of UG Graduation and Outcomes Category. You can also move a lead to another program.

The page is plain HTML, CSS and JS with no build step, hosted on GitHub Pages. It talks **only** to n8n webhooks. n8n holds every secret.

## Architecture

```
 Browser (GitHub Pages, public)
 ┌──────────────────────────────────────────┐
 │ index.html · app.js · api.js · config.js │
 │ token in sessionStorage                  │
 │ edits, filters, Done list in localStorage│
 └───────────────┬──────────────────────────┘
                 │ HTTPS + header X-Console-Token
                 ▼
 n8n (holds all credentials)
 ┌──────────────────────────────────────────┐
 │ GET  /console/meta       option lists    │
 │ GET  /console/leads      leads + AI data │
 │ POST /console/writeback  3 fields only   │
 │ POST /console/move       program change  │
 │ POST /console/retry      clear timestamp │
 │ every route: Header Auth, CORS = Pages   │
 └──────┬───────────────────────┬───────────┘
        │ SuperLeap API         │ Google Sheets
        ▼                       ▼
  SuperLeap CRM           LQ spreadsheet
  (lead object)           All Leads · Audit · Test
                                ▲
                                │ reads/writes every 5 min
                     LQ Automation (Apify → Claude → Gemini fallback)
```

## Files

| File | Purpose |
|---|---|
| `index.html` | Markup, Content Security Policy, font links |
| `styles.css` | Theme tokens (light/dark), layout, components |
| `config.js` | Non-secret settings only |
| `api.js` | HTTP client, error mapping, normalisation, in-browser mock backend |
| `app.js` | State, rendering, actions, keyboard shortcuts |

## Quick start (no n8n needed)

1. Leave `ENVIRONMENT: 'mock'` in `config.js`.
2. Serve the folder locally. ES modules don't load from `file://`, so use a server, for example `python3 -m http.server 8080`.
3. Open `http://localhost:8080` and enter the passcode `demo`.

The mock backend has 30 invented PGP leads with `@example.com` emails. It includes:
- queued and processing leads, which become ready after about 1 minute
- automation failures, one lead with no LinkedIn URL, and Forge leads (one stored in the legacy "Forge"-as-category form)
- one lead with missing reasoning, one with low confidence, a shared LinkedIn URL and a duplicate row
- lead `MOCK-1004`, whose first write fails with a simulated 502

## Deploy to GitHub Pages

1. Push these files to the root of a repository (or `/docs`).
2. Go to **Settings → Pages**, set Source to *Deploy from a branch*, and choose the branch and folder.
3. Your origin is `https://<user-or-org>.github.io`. Set it as the only allowed CORS origin in every n8n webhook.
4. Once n8n is live, set `ENVIRONMENT` to `'production'` and `N8N_BASE_URL` to your n8n webhook base. Keep `DRY_RUN: true` until the checklist below passes.

## Config reference (`config.js`)

| Key | Default | Meaning |
|---|---|---|
| `N8N_BASE_URL` | placeholder | n8n webhook base, no trailing slash |
| `ENVIRONMENT` | `'mock'` | `production`, `staging` or `mock`. Shown as a badge in the top bar |
| `DRY_RUN` | `true` | Writes and moves send `dryRun: true`. n8n must send them to the **Test** tab instead of SuperLeap |
| `MOCK_PASSCODE` | `'demo'` | Used only by the mock backend |
| `PROGRAM_SCOPE` | `'PGP'` | Only leads in this program are fetched and shown |
| `VISIBLE_CATEGORIES` | 4 values | Lead Category options offered. SuperLeap also allows Very High and Upper Medium |
| `HIGH_CONFIDENCE` | `0.85` | Threshold for "Select all high-confidence" |
| `POLL_INTERVAL_MS` | `20000` | Auto-refresh while any lead is queued or processing. Pauses while the tab is hidden |
| `REQUEST_TIMEOUT_MS` | `30000` | Request is treated as an n8n timeout after this |
| `PAGE_SIZE` | `24` | Cards per page |
| `SUPERLEAP_RECORD_URL` | SuperLeap pattern | Builds the "Open in SuperLeap" link |
| `FALLBACK` | SuperLeap values (9 Dec 2026) | Used only if `/console/meta` doesn't return a list. The UI warns when this happens |

**Never** put API keys, SuperLeap tokens, Google credentials, or Apify, Anthropic or Gemini keys in any file here. The repo and page are public.

## API contract n8n must implement

Every route uses **Header Auth** with header `X-Console-Token`. Every response is JSON and goes out through a *Respond to Webhook* node. Errors are always `{"ok": false, "error": "human-readable message"}` with a 4xx/5xx status. A wrong token returns **401** (403 is treated the same way).

### `GET /console/meta`
Returns the option lists, read from SuperLeap's field definitions (`describe_object` on `lead`):
```json
{ "ok": true,
  "programs":   ["PGP", "UG", "Forge", "..."],
  "categories": ["High", "Medium", "Lower Medium", "Low", "Very High", "Upper Medium"],
  "outcomes":   ["H1", "H2", "H3", "EIR", "FS", "Operator", "M1"],
  "ugYears":    ["2024", "2025", "...", "2028 and beyond", "On or before 2024", "N/A"] }
```
The console also calls this endpoint to check the passcode on unlock.

### `GET /console/leads?program=PGP&page=1&pageSize=200`
SuperLeap leads with `program_name = PGP` and an empty `lead_category`, left-joined to the "All Leads" sheet on `lead_id`, falling back to `linkedinUrl`.
```json
{ "ok": true, "hasMore": false, "leads": [ {
  "leadId": "SuperLeap record id",
  "name": "…", "email": "…", "linkedinUrl": "…", "program": "PGP",
  "createdAt": "2026-12-01T10:00:00Z",
  "status": "queued | processing | ready | failed | no_linkedin",
  "error": "stage + message from the Errors tab, if failed",
  "aiCategory": "High | Medium | Lower Medium | Low | '' | 'Forge'",
  "qualificationNotes": "'' | Old | Fresher | Forge | Currently enrolled | Veteran | Broken link | Poor profile",
  "reasoning": "bullets joined by ' • '",
  "confidenceScore": 0.82,
  "ugGradYear": "2024 (AI year from the sheet's gradYear column)",
  "currentUgYear": "SuperLeap year_of_ug_graduation (may be empty)",
  "outcomesCategory": "SuperLeap outcomes_category (may be empty)"
} ] }
```
How `status` is derived from the sheet's `timestamp` column:
- empty → `queued`
- `processing:<iso>` → `processing`, or `queued` if the timestamp is more than 15 minutes old
- the legacy value `processing` → `queued`
- `failed` → `failed`
- any ISO timestamp → `ready`
- no sheet row and no LinkedIn URL → `no_linkedin`

### `POST /console/writeback`
```json
{ "leadId": "…", "requestId": "uuid",
  "changes": { "lead_category": "High", "year_of_ug_graduation": "2024", "outcomes_category": "H3" },
  "before":  { "lead_category": "", "year_of_ug_graduation": "", "outcomes_category": "" },
  "dryRun": true }
```
`changes` holds only the fields that changed, and only those three keys are allowed. n8n must:
- reject any other key, and any blank value
- treat a `requestId` that's already in the Audit tab as already done, and return the stored result
- update SuperLeap, unless `dryRun` is set, in which case it appends to the **Test** tab instead
- append to **Audit**: timestamp, leadId, before, after, requestId, dryRun

Response: `{"ok": true, "updated": ["lead_category", "…"]}`.

### `POST /console/move`
```json
{ "leadId": "…", "requestId": "uuid", "fromProgram": "PGP", "toProgram": "Ascend", "dryRun": true }
```
Sets `program_name = toProgram` and `transferred_from = fromProgram` in SuperLeap (or the Test tab when dry), then appends to Audit. Returns `{"ok": true}`.

### `POST /console/retry`
```json
{ "leadId": "…", "linkedinUrl": "…", "requestId": "uuid" }
```
Clears that lead's `timestamp` cell in "All Leads" so the scheduler picks it up again. Returns `{"ok": true}`.

### CORS
For each Webhook node, set **Allowed Origins (CORS)** to your exact Pages origin, for example `https://mesa-admissions.github.io`, with no trailing slash and no wildcard. The browser sends a preflight because of `X-Console-Token`, so the response must allow:
- methods `GET, POST, OPTIONS`
- headers `X-Console-Token, Content-Type`

To let the console read `Retry-After` on a 429, also expose that header.

## Rotating the passcode

1. In n8n, open **Credentials → (your Header Auth credential)** and change the value. All console webhooks share this one credential.
2. Share the new passcode with the team out of band. Don't put it in the repo or Slack channel topics.
3. Anyone with an open console gets a 401 on their next request and lands back on the passcode screen. No redeploy is needed.

The token lives in `sessionStorage`, so closing the tab forgets it. **Lock** in the top bar clears it immediately.

## Testing endpoints with curl

```bash
BASE="https://YOUR-N8N-HOST/webhook"
TOKEN="the-passcode"
ORIGIN="https://YOUR-ORG.github.io"

# Meta / passcode check
curl -s "$BASE/console/meta" -H "X-Console-Token: $TOKEN" | jq

# Wrong token → expect 401 and {"ok":false,...}
curl -si "$BASE/console/meta" -H "X-Console-Token: wrong" | head -n 1

# Leads
curl -s "$BASE/console/leads?program=PGP&page=1&pageSize=50" -H "X-Console-Token: $TOKEN" | jq '.leads | length'

# CORS preflight → expect Access-Control-Allow-Origin: $ORIGIN
curl -si -X OPTIONS "$BASE/console/writeback" \
  -H "Origin: $ORIGIN" -H "Access-Control-Request-Method: POST" \
  -H "Access-Control-Request-Headers: x-console-token,content-type" | grep -i access-control

# Dry-run write (goes to the Test tab)
curl -s -X POST "$BASE/console/writeback" -H "X-Console-Token: $TOKEN" -H "Content-Type: application/json" \
  -d '{"leadId":"LEAD_ID","requestId":"test-001","changes":{"lead_category":"Medium","year_of_ug_graduation":"2021","outcomes_category":"H3"},"before":{"lead_category":"","year_of_ug_graduation":"","outcomes_category":""},"dryRun":true}' | jq

# Same requestId again → expect the same result and no second Audit row
# Disallowed field → expect 400 {"ok":false}
curl -s -X POST "$BASE/console/writeback" -H "X-Console-Token: $TOKEN" -H "Content-Type: application/json" \
  -d '{"leadId":"LEAD_ID","requestId":"test-002","changes":{"email":"x@y.z"},"dryRun":true}' | jq

# Retry qualification
curl -s -X POST "$BASE/console/retry" -H "X-Console-Token: $TOKEN" -H "Content-Type: application/json" \
  -d '{"leadId":"LEAD_ID","requestId":"test-003"}' | jq
```

## Troubleshooting

**"Network error or blocked by CORS"**
- Open DevTools → Console. A CORS error there means the webhook's allowed origin doesn't exactly match the page origin. Check scheme, subdomain, and that there's no trailing slash.
- If only failed requests show CORS errors, n8n's error responses (including auth failures) are missing the CORS headers. Make sure the error branches also go out through a Respond to Webhook node.
- A preflight (`OPTIONS`) that returns 404 means the webhook isn't active. Activate the workflow and use the production URL, not `/webhook-test/`.

**Stuck on the passcode screen / 401**
- The token must match the Header Auth credential exactly, including case and spaces.
- The header name in the credential must be `X-Console-Token`.
- Check that the passcode wasn't rotated.

**Empty list ("Inbox zero")**
- Check that `PROGRAM_SCOPE` matches SuperLeap's value exactly: `PGP`.
- In SuperLeap, confirm there are PGP leads with an empty Lead Category.
- Call `/console/leads` with curl. If it returns `{"leads":[]}`, the n8n query is the problem. Note that SuperLeap enum fields are matched with `IS NULL`.
- Check that filters aren't hiding everything: use **Clear filters** or the help dialog's **Clear local data**.

**Cards stay "Queued"**
- The LQ Automation must be active, and the sync step must have added the lead's row to "All Leads".
- A row marked `failed` shows under Needs Attention. Use **Retry qualification** there.

**"n8n timed out"**
- Writes carry a `requestId`, so pressing Retry is safe and won't double-write.

## Keyboard shortcuts

| Key | Action |
|---|---|
| `J` / `K` | Next / previous card (moves across pages) |
| `R` | Open reasoning for the focused card |
| `W` | Write the focused card (opens the confirm dialog) |
| `?` | Help overlay |
| `Esc` | Close the dialog, or leave a field |

## What's stored in the browser

- **`sessionStorage`**: the passcode token.
- **`localStorage`**:
  - filters
  - unsynced edits, for 14 days
  - the Done list (name, lead ID, written values), for 7 days

On a shared computer, use **? → Clear local data** and **Lock** when you're done.

## Go-live test checklist

### Mock mode
- [ ] Passcode `demo` unlocks; a wrong passcode shows "not accepted"
- [ ] Stats bar adds up: total = awaiting + ready + failed
- [ ] Queued shows shimmer, Processing shows a spinner, and both turn Ready within about 1 minute without a manual refresh
- [ ] Switching to another browser tab pauses polling ("auto-refresh on" disappears), and it resumes when you come back
- [ ] A Forge lead (including MOCK-1012, the legacy form) shows the purple banner, and Write stays disabled until a category is chosen
- [ ] Write stays disabled until Category, UG year and Outcomes are all valid, and the help text says what's missing
- [ ] The confirm dialog shows before → after for all three fields and marks the unchanged ones
- [ ] Double-clicking Write sends only one request (the button disables immediately)
- [ ] Writing MOCK-1004 fails once with a 502 and shows "Write failed"; **Retry write** then succeeds
- [ ] A synced card moves to Done with a timestamp and a "Dry run" tag; "Synced today" goes up
- [ ] Mark as reviewed keeps your edits after a page reload, and nothing is sent
- [ ] Move to… opens "Move <name> from PGP to X?" and the card leaves the queue with a toast
- [ ] Retry qualification on a failed lead moves it to Processing
- [ ] Bulk: "Select all high-confidence" skips leads with no Outcomes and says how many; "Write selected" runs one lead at a time with progress and a result per lead; "Stop after current" works
- [ ] Search finds leads by name, email or LinkedIn URL; filters and sort persist after reload
- [ ] J / K / R / W / ? all work; Esc closes dialogs; focus returns to the card
- [ ] Dark mode toggle works and follows the system setting by default
- [ ] Keyboard only: you can reach and use every control, and focus rings are visible
- [ ] At 375 px wide there is one column with no horizontal scrolling; at tablet width two columns; on a wide screen three
- [ ] Leads with no email and with an invalid LinkedIn URL render safely
- [ ] A name containing `<img src=x onerror=alert(1)>` renders as plain text (edit a mock name in api.js to test)

### Against n8n, with `DRY_RUN: true`
- [ ] The env badge says "Production n8n" and "Dry run" is visible
- [ ] Every curl test above passes
- [ ] A write lands in the **Test** tab, an **Audit** row appears, and **SuperLeap is unchanged**
- [ ] Re-sending the same requestId doesn't create a second Audit row
- [ ] A move lands in Test and Audit, and SuperLeap is unchanged
- [ ] Rotating the passcode sends an open console back to the lock screen
- [ ] Killing n8n (or using a wrong URL) shows a friendly network error, not a blank page

### Going live
- [ ] Set `DRY_RUN: false`, commit, and wait for Pages to redeploy
- [ ] Write one real lead and check all three fields in SuperLeap
- [ ] The next refresh no longer returns that lead
- [ ] Move one real lead: `program_name` and `transferred_from` are correct in SuperLeap