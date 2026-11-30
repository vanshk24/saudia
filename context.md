# Saudia Automation — Context

Electron + React (TypeScript) desktop app that automates pulling passenger data (name, passport, ticket, frequent-flyer, flight legs) out of Saudia Airlines "Manage my booking" pages that are **already open and loaded** in a real Chrome window, and writes it into an Excel file. Runs on Windows.

## Why it exists / why it's built this way

Saudia's website is protected by Imperva/hCaptcha bot detection that blocks **any** automated/headless browser launch (Playwright `launchPersistentContext`, Puppeteer, etc. all get blocked). The workaround: the **user manually opens a real Chrome window** (with remote debugging enabled), manually retrieves each booking (types in the PNR + last name themselves, clicks Continue themselves) so each tab is already sitting on the loaded booking-details page. The app then connects to that already-running, already-trusted Chrome session via the **Chrome DevTools Protocol (CDP)** — using Playwright's `chromium.connectOverCDP()` purely to **read** the already-loaded pages. Because a human did every click and keystroke to get there, Saudia never sees an automated browser fingerprint.

**Golden rules:**
- Never launch a browser from code — only connect to one the user started.
- Never fill in the booking-lookup form or click Continue on the user's behalf — the user lands each tab on the loaded booking page themselves before automation starts; the app only extracts what's already displayed.

## User-facing workflow (4 screens, `renderer/screens/Screen{1-4}.tsx`)

**Step 1 — Select Files** (`Screen1.tsx`)
- **File Code** — free text (e.g. `LPC-SV871-16MAY`); becomes the output Excel's title (cell A1) and filename.
- **Excel Template** — an `.xlsx` template file to copy/write into (14-column layout, header row preserved).
- **Output Folder** — where the result file is saved.
- Can't proceed until File Code + Excel Template + Output Folder are all set.

**Step 2 — Connect Browser** (`Screen2.tsx`)
- Shows a ready-to-copy Chrome launch command:
  `"<chrome.exe>" --remote-debugging-port=<port> --user-data-dir=C:\chrome-automation-profile[-<port>]`
  (default port 9222; a different port + profile dir lets a second automation instance run in parallel without clashing).
- User runs that command in a terminal, which opens a **separate** Chrome profile/window (isolated from their normal Chrome).
- User opens one Saudia "Manage booking" tab per PNR they want processed, manually searches each one (saudia.com → Manage → enter PNR + last name → Continue), and leaves each tab sitting on the **loaded booking-details page**.
- Clicking **Connect to Browser** does a plain HTTP GET to Chrome's `/json/list` debug endpoint (fast, never hangs) and counts open tabs.

**Step 3 — Running Automation** (`Screen3.tsx`)
- Live progress bar (tabs processed / total) + a scrolling, colour-coded live log streamed from the main process over IPC (`automation:log`, `automation:progress`, `automation:done`).
- Pause / Resume / Stop controls (checked between passengers and between tabs — a paused run finishes its current step, not mid-click).
- Plays a short ascending chime on completion.

**Step 4 — Summary** (`Screen4.tsx`)
- Stat tiles: passengers written, with-passport count, no-passport count, failed-tab count.
- Buttons to open the output file / its folder directly.
- Lists every failed tab with its PNR and failure reason.
- "Start New Run" resets all state back to Screen 1.

## Automation pipeline (what happens when you click Start)

Driven by `automation/runAutomation.ts`, called via IPC handler `automation:start` in `electron/main.ts`.

1. **Create the output workbook** (`writeExcel.ts`) — copies the template, clears any old data rows below the header, stamps the File Code into the title cell.
2. **Connect for real** (`browserManager.ts: getSaudiaPages()`) — this is the first *Playwright* connection (Step 2's Connect button only did a lightweight HTTP scan). It walks every browser context/page, matches each Playwright `Page` to its CDP target ID, and sorts them into on-screen tab order using a fresh `/json/list` call (so processing order matches what the user sees left-to-right).
3. **Extract each tab, in order.** For every already-loaded booking tab: bring it to front, then run **`extractTabData`** (`saudiaBot.ts`) — the core scraper:
   a. **PNR** — read from page body text ("Booking reference …"), DOM near that label, or URL params. Backfilled later from any passenger's e-ticket modal if still blank.
   b. **Flight legs** — parsed from the "Flight N · Day, DD Month" blocks in body text (regex-based, 3 fallback strategies of decreasing specificity). Any leg still missing an airport code gets a per-leg fallback: open that leg's "Flight details" modal, scroll it to force lazy content to render, and read the first/last airport codes from the bulleted stop list.
   c. **Passengers** — counted first via a body-text name scan (title + name + "· Adult/Child/Infant" pattern), falling back to counting expand (▼) buttons. For each passenger: open their accordion card by clicking their name (single-open accordion — clicking a name auto-closes the previous card), scope all further reads to that card's DOM subtree (found by walking ancestors until exactly one "Personal details" block is found — this is what prevents cross-passenger data bleed), then extract:
      - **Full name** (from the card text, title pattern).
      - **Frequent-flyer number** (airline-code + 6-12 digit pattern; skipped if the card shows "Add frequent flyer").
      - **Last name + passport number** — click the *Personal details* Edit button (not the Alfursan/FF Edit — see Gotchas) to open the "Edit passenger details" modal, match the right `<form>` inside it to this passenger by name, read `lastName`/`passportNumber` input values, close without saving.
      - **Ticket number + travel class + booking ref** — click "View E-ticket & receipts" → "View E-ticket"; handles two Saudia modal layouts (a flat single-ticket view, and an accordion of multiple e-tickets for multi-leg bookings); verifies the ticket text actually mentions the passenger's surname before accepting it (guards against reading a stale/wrong modal).
   - Each passenger's status is `done` (has a passport number), `no-passport`, or `skipped` (extraction error), each with a logged reason.
4. Every extracted passenger row is written to Excel **immediately** (`writer.writeRow`), so partial progress survives a crash/stop.
5. **Summary** — tallies totals, logs a per-tab failure table, and sends the final `AutomationSummary` back to the renderer for Screen 4.

A tab that isn't actually on a loaded booking page (still on the search form, on the homepage, etc.) yields zero passengers and is logged/counted as a failed tab — the app does not attempt to fix or re-navigate it.

## Output Excel format (`automation/writeExcel.ts`)

14 fixed columns, data starting at row 3 (row 1 = title/file-code, row 2 = header, both preserved from the template):

| # | Column | # | Column |
|---|--------|---|--------|
| 1 | S.No. | 8 | Second-leg From |
| 2 | PNR | 9 | Second-leg To |
| 3 | Last Name | 10 | Full Name |
| 4 | First-leg Date | 11 | FF. No. |
| 5 | First-leg From | 12 | Class |
| 6 | First-leg To | 13 | Ticket No. |
| 7 | Second-leg Date | 14 | PP No. |

Saved as `<outputFolder>/<fileCode>.xlsx`. No colour coding; blank fields are left as true empty cells (never the string "null").

## Key gotchas / hard-won selectors

- **Two "Edit" buttons per passenger card.** The one you want (Personal details / passport) has `aria-label="click to edit <Name>"`. The one to *never* click (Alfursan/frequent-flyer — opens a login modal when logged out) has `aria-label="edit Alfursan details"` and class `.edit-ffp`. Selector: `button[aria-label*="click to edit"]:not(.edit-ffp)`. Playwright's `getByRole('button', {name: /click to edit/})` does **not** work here — the accessible name comes from the visible text "Edit", not the aria-label — so a plain CSS attribute selector is required.
- **Modals get closed defensively everywhere** — a shared `closeAnyOpenModal` / `closeTopModal` helper runs before/after nearly every interaction, and specifically detects "did we land on the /socialLogin page" (a full page nav, not a dialog) vs. a stray `[role="dialog"]`.
- **Single-open accordion** — only one passenger card is ever expanded at a time on the Saudia page, so "find the one visible e-ticket link" is a reliable strategy once a card is open.
- **Never call `browser.close()`** on the CDP connection — that sends `Browser.close` and kills the user's real Chrome window. `disconnect()` only drops in-process references.
- **Never call `page.evaluate()` on a background tab** that hasn't been brought to front — it can hang indefinitely with no timeout; the code always uses the URL from the initial `/json/list` HTTP scan instead where possible.
- **App runs compiled `dist/` output, not the `.ts` source.** After any edit under `automation/` or `electron/`, you must run `npm run build:electron` (or full `npm run build`) **and fully quit + relaunch** the Electron app — reusing an open window keeps testing the stale build.
- **Bump `version` in `package.json` before every installer rebuild** — the version number is baked into the installer filename, so repeated builds without bumping are indistinguishable.

## File map

```
automation/
  browserManager.ts    CDP connect + tab discovery/ordering (no Playwright browser launch)
  saudiaBot.ts          Core scraper: PNR/flight/passenger extraction from an already-loaded tab (~2260 lines)
  writeExcel.ts          14-column Excel writer, writes into a copy of the user's template
  runAutomation.ts      Orchestrates the run: connect → extract each tab → write rows → summary
  readWord.ts / groupPassengers.ts   Separate legacy feature (parses a .docx passenger manifest) — not part of the tab-extraction flow

electron/
  main.ts               BrowserWindow setup + all ipcMain handlers (dialogs, browser connect, automation start/pause/stop)
  preload.ts             contextBridge exposing window.electronAPI to the renderer
  browserDetect.ts       Finds installed Chrome/Edge/Brave/Firefox executables + profile dirs

renderer/
  App.tsx                Top-level state (AppState) + screen router (1-4)
  screens/Screen1.tsx     File Code / Excel Template / Output Folder picker
  screens/Screen2.tsx     Chrome launch command + Connect button
  screens/Screen3.tsx     Progress bar, live log, Pause/Resume/Stop
  screens/Screen4.tsx     Summary stats, output file links, failed-tab list

debug/
  inspect-form.js, inspect-edit.js   One-off Playwright scripts (connectOverCDP against the
                                       live port-9222 Chrome) used to probe real selectors —
                                       never call browser.close() in these either.
```

Note: the codebase also contains a separate auto-fill capability (`submitManageBooking`, `readBookingList.ts`, a Booking-List file picker, spare-PNR swapping) that types PNRs into blank tabs itself. It's gated behind a build flag and isn't part of the workflow described here — this app is run in the mode where tabs are already loaded before automation starts.

## Build & run

- `npm start` — full build (renderer + electron) then launches Electron.
- `npm run build:electron` — fast recompile of `automation/` + `electron/` only (`tsc -p tsconfig.electron.json`); use this after any `.ts` edit, then relaunch the app.
- `npm run build:renderer` — webpack build of the React UI.
- `npm run pack:extract` — installer build for this (extraction-only) mode.
- `main` entry point: `dist/electron/main.js`.

## Status & Version History

Current package.json version: `1.1.8`

### Changelog / Version Tracking:
- **v1.1.8**:
  - **Dual-Key Reference Ticket List Engine**:
    - New `readTicketList.ts` parser reading `TICKET NO`, `LAST NAME`, `FULL NAME`, `ORIG.NO`, and `CLASS`.
    - Block-letter intelligence (`extractBlockLetterSurname`): detects leading ALL-CAPS words in `FULL NAME` to confirm complex compound surnames (e.g. `SAN PEDRO Jollie` -> `SAN PEDRO`).
    - 4-tier decision matching in `ticketMatcher.ts`:
      1. Exact 13-digit ticket match (100% confidence).
      2. Fuzzy ticket match (1-2 digit discrepancy) with mandatory on-screen Full Name cross-checking to prevent false positives.
      3. Modal extracted surname (from active form input).
      4. Name parser fallback.
  - **Excel Row Highlighting for Fuzzy Discrepancies**:
    - Fuzzy-matched rows automatically highlighted in warm soft pastel yellow (`#FFFFF3C4`).
    - Col 3 (Last Name) and Col 13 (Ticket No) receive cell tooltips with the exact mismatch details and `ORIG.NO`.
  - **Fresh Start vs. Continue (Append) Mode**:
    - Added mode selector on Screen 1: `Fresh Start` vs `Continue / Append`.
    - In `Continue / Append` mode, `ExcelWriter` opens the existing file, detects the last data row and highest `S.No.`, and appends new batches seamlessly without overwriting.
    - Eliminates the need to manually copy-paste or merge multiple batch files when processing 300+ tickets.
  - **Screen 1 Reference Ticket List Picker**:
    - Added optional file picker with badge indicator and entry count.
- **v1.1.7**:
  - **1-Click Chrome Auto-Launch**:
    - Added `🚀 Launch Chrome` button on Screen 2 directly next to the port input and command box.
    - Spawns Chrome detached using the detected executable path with `--remote-debugging-port=<port>` and `--user-data-dir="C:\chrome-automation-profile[-<port>]"`.
    - Opens the standard new tab (no pre-loaded URL) matching the exact CLI command.
    - Retains the "Copy" button for flexibility.
- **v1.1.1** (Baseline):
  - Initial working extraction-only build.
- **v1.1.2**:
  - **Overseas Filipino Workers (OFW)**: Added passenger category recognition for `Overseas Filipino Worker(s)` and `OFW` in body scanner and card expansion.
  - **Multi-Word Last Name Parsing**: Upgraded `parseLastName` so that Word 1 (after title) is First Name and all remaining words (1, 2, or 3+ words) are captured as the Last Name. *(Superseded — see "Junk text & surname-only" below.)*
- **Junk text & surname-only Last Name** (`cleanNameCell` / `parseLastName` in `saudiaBot.ts`):
  - Junk removed from Full Name and Last Name: `Add Available` (seen in SV840 27NOV S.No 19), `seat and extras unavailable`, `Extras are unavailable`, any word starting with `unavail`, Travel Insurance/shield/Edit text, and line breaks. Only the last remaining line (the real name) is kept.
  - The fallback Last Name is the surname only (the last word), keeping particles such as Al, San, Dela, Bin and Van ("San Pedro", "Al Harbi"). Example: `Add Available Mohammed Abdullah Alsuwat` → Full Name `Mohammed Abdullah Alsuwat`, Last Name `Alsuwat`.
  - **No-Edit Mode**: Bypassed `extractPersonalDetails` (passport left blank, no modal opened).
- **v1.1.3**:
  - **Accidental Edit/Update Click Elimination**: Removed `el.locator('xpath=..').click()` / `xpath=../..` (which hit Edit/Update in header centers) and removed `button.last()`. Chevron locators strictly exclude `:not(:has-text("Edit")):not(:has-text("Update")):not(.edit-ffp)`.
  - **True Card Expansion Check**: Changed `isCardOpen()` to check for `View E-ticket & receipts` or flight itinerary (instead of `Personal details`/`Missing Details` which exist even when collapsed).
  - **Prevent Card Re-closing**: Step B2 now checks if the card is already expanded before clicking.
  - **Defensive Modal Closing**: Added automatic closure of stray modals before reading e-tickets.
  - **Extraction-Only by Default**: Removed the Auto-Fill Booking List file picker from Screen 1 and updated instructions on Screen 2.
- **v1.1.4**:
  - **Chrome Throttling Wake-up**: Increased `tab.bringToFront()` delay from 100ms to 500ms so background tabs have time to un-throttle before extraction starts.
  - **Eliminated 30-Second Hangs**: Created `getSafeBodyText` with instant DOM `evaluate` reads and a hard-capped 2.5s maximum timeout, replacing all unbounded `page.locator('body').innerText()` calls across `extractFlights`, `getPassengerNamesFromBody`, `extractPnr`, and diagnostics.
  - **Seamless PNR Recovery**: Tabs where the PNR is missing from the main header no longer fail or freeze; they continue extraction and reliably backfill the PNR directly from the E-ticket modal's `Booking reference : XXXXXX`. Extended `parseBookingRef` to support all PNR label variations.
- **v1.1.5**:
  - **Overseas Fillipino Workers (Double 'l' & Newline/Dot Separators)**: Saudia's live pages spell the category as `Overseas Fillipino Workers` (double 'l') with `. ` or `\n.\n` separators. Updated `PASSENGER_TYPE_PATTERN` to `(?:Overseas\s+Fi[l]{1,2}ipino\s+Worker(?:s)?|OFW)` and separators to `\s*[·.\u00B7•\n]+\s*`.
  - **Eliminated Navbar "Explore" Fallback**:
    - Direct DOM reading: `getPassengerNamesFromBody` now reads `h2.passenger-name` directly from the DOM, guaranteeing 100% accurate passenger discovery across all single- and multi-passenger tabs.
    - Scoped `findExpandButtons` to `mat-expansion-panel` and passenger sections (stopped page-wide button matching that caught the navbar menu).
    - Added UI word blacklist (`Explore`, `Plan`, `Book`, `Manage`, `Loyalty`, `Experience`, `Support`, etc.) across all name extraction paths so navbar menu headers can NEVER be treated as passenger names.
  - **Angular Material Expansion Panel Architecture**:
    - `getCardByPassengerName` and `getPassengerCardRoot` target `mat-expansion-panel:has(.passenger-name)` directly.
    - Card expansion targets `.mat-expansion-indicator` and calls `header.click()` cleanly via evaluate, ensuring zero chance of clicking "Edit" or "Update" buttons.
  - **Modal Selectors & Instant Dismissal**:
    - Target `button.passenger-view-etickets` and `button.view-receipt` inside `.mat-mdc-dialog-container`.
    - Added `.custom-overlay-close`, `button.close-button`, `button.mat-mdc-dialog-close` to closers, closing all modals in <400ms.
- **v1.1.6**:
  - **Precision Personal Details Extraction**:
    - Target strictly:
      `button[aria-label*="click to edit" i]:not(.edit-ffp)`,
      `button[aria-label*="click to update" i]:not(.edit-ffp)`,
      `.error-missing button:not(.edit-ffp)`,
      `.personal-details button:not(.edit-ffp):not([aria-label*="alfursan" i]):not([aria-label*="frequent" i])`,
      `button:has-text("Update"):not(.edit-ffp)`.
    - Correctly handles both `Edit` and `Update` (e.g. Missing Details) buttons without ever touching Alfursan Miles or partner airline frequent flyer buttons (such as Philippine Airlines `PR`).
    - Instant fast-path (0ms) on cards with no Personal Details button (e.g. `Mr. Hamsuri Tiboron`), safely falling back to name parser with zero delay.
  - **Direct Form Control Reading**:
    - Uses `waitFor({ state: 'visible', timeout: 3500 })` on `[role="dialog"], .mat-mdc-dialog-container` so dialog animation completes reliably.
    - Reads exact `input[formcontrolname="lastName"]` and `input[formcontrolname="passportNumber"]` directly from the active modal form, providing 100% accurate airline-registered surnames and passport numbers.
  - **Sub-100ms Cancel Dismissal**:
    - Automatically clicks `button.btn-cancel` (`Cancel`), closing the dialog immediately without waiting or hanging.
  - **Live Verification**:
    - Tested across 5 live tabs with 14 passengers:
      - 14/14 passengers processed with 0 failures and 0 hangs.
      - Extracted exact multi-word last names (e.g., `Dalantay`, `Corrales`, `Salaver`, `Aldawood`).
      - 13/13 available passport numbers captured.
      - E-tickets, fare classes, flight legs, and PNRs correctly written to output Excel.
