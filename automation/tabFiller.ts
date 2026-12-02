import { Page } from 'playwright-core';
import ExcelJS from 'exceljs';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { connectToBrowser, getSaudiaPages } from './browserManager';
import { withTimeout, TimeoutError } from './cdpRaw';
import { fileLog } from './fileLog';

/** Max time to wait for any single in-page check before treating the tab as unresponsive. */
const TAB_CHECK_TIMEOUT_MS = 10_000;
/** Max time for one click on a form field (was 3s — too short for tabs waking from background). */
const CLICK_TIMEOUT_MS = 10_000;
import { readTicketList, TicketListEntry, normalizeTicketNumber } from './readTicketList';

export interface TabFillResult {
  filledCount: number;
  skippedRedCount: number;
  alreadyFilledTabs: number;
  lastFilledSNo: number | null;
  nextSNo: number | null;
  completedAllTickets: boolean;
  stopped: boolean;
}

type LogFn = (msg: string) => void;
type ProgressFn = (update: { current: number; total: number; currentPnr: string }) => void;

let _stopFillRequested = false;
const _filledTargetIds = new Set<string>();

export function requestStopFill(): void {
  _stopFillRequested = true;
}

export function clearFilledTabHistory(): void {
  _filledTargetIds.clear();
}

/**
 * Checks if a tab is already on a loaded booking details page (not homepage/manage form).
 * Matches all Saudia booking URLs including managemybooking, manage-my-booking, trip-details.
 */
function isLoadedBookingPage(url: string): boolean {
  const lower = url.toLowerCase();
  return (
    lower.includes('managemybooking') ||
    lower.includes('manage-my-booking') ||
    lower.includes('manage-booking') ||
    lower.includes('my-booking') ||
    lower.includes('booking-details') ||
    lower.includes('trip-details') ||
    lower.includes('/manage/')
  );
}

/**
 * Checks if a tab is sitting on the homepage or Manage form with an EMPTY ticket input.
 * Uses fast targetId & URL checks first (0ms) before touching Playwright evaluate.
 */
async function classifyTab(page: Page, knownUrl?: string, targetId?: string): Promise<'eligible' | 'already-filled' | 'not-applicable' | 'unresponsive'> {
  try {
    if (targetId && _filledTargetIds.has(targetId)) {
      return 'already-filled';
    }

    const url = knownUrl || page.url();
    if (!url.toLowerCase().includes('saudia.com')) return 'not-applicable';
    if (isLoadedBookingPage(url)) return 'not-applicable';

    const liveUrl = page.url();
    if (liveUrl && isLoadedBookingPage(liveUrl)) return 'not-applicable';

    let existingVal = '';
    try {
      existingVal = await withTimeout(page.evaluate(() => {
        const t = document.querySelector('input[formcontrolname="eticketnum"]') as HTMLInputElement | null;
        return t ? t.value.trim() : '';
      }), TAB_CHECK_TIMEOUT_MS, 'Tab check');
    } catch (e) {
      if (e instanceof TimeoutError) return 'unresponsive';
      existingVal = '';   // other errors (e.g. mid-navigation): treat as empty, as before
    }

    if (existingVal.length > 0) {
      if (targetId) _filledTargetIds.add(targetId);
      return 'already-filled';
    }
    return 'eligible';
  } catch {
    return 'not-applicable';
  }
}

/**
 * Ensures the "Manage" tab is open on a Saudia homepage tab.
 */
async function openManageTab(page: Page): Promise<boolean> {
  await page.bringToFront().catch(() => {});

  const tktInput = page.locator('input[formcontrolname="eticketnum"]').first();
  if (await tktInput.isVisible({ timeout: 400 }).catch(() => false)) {
    return true;
  }

  const clickedManage = await withTimeout(page.evaluate(() => {
    const el =
      document.getElementById('mat-tab-group-SaudiaWebApp0-label-1') ||
      Array.from(document.querySelectorAll('[role="tab"], [id*="-label-1"]')).find(
        e => (e.textContent || '').trim().toLowerCase() === 'manage'
      );
    if (el) {
      (el as HTMLElement).click();
      return true;
    }
    return false;
  }), TAB_CHECK_TIMEOUT_MS, 'Click Manage').catch(() => false);

  if (!clickedManage) {
    return false;
  }

  try {
    await tktInput.waitFor({ state: 'visible', timeout: 4000 });
    return true;
  } catch {
    return false;
  }
}

/**
 * Types a value into an Angular Material input field using force click (bypasses floating label)
 * and real keystrokes, dispatching input/change events without submitting.
 */
async function fillInputField(page: Page, selector: string, value: string): Promise<boolean> {
  const input = page.locator(selector).first();
  if (!(await input.waitFor({ state: 'visible', timeout: 5000 }).then(() => true).catch(() => false))) {
    return false;
  }

  await input.click({ force: true, timeout: CLICK_TIMEOUT_MS });
  await input.fill('', { timeout: CLICK_TIMEOUT_MS });
  await input.pressSequentially(value, { delay: 25, timeout: 30_000 });
  await withTimeout(input.evaluate((el: HTMLInputElement) => {
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }), TAB_CHECK_TIMEOUT_MS, 'Field events').catch(() => {});

  return true;
}

/**
 * Auto-fills all eligible open Saudia tabs starting from `startSNo`.
 * - Skips rows highlighted in red (`entry.isRed === true`).
 * - Clicks "Manage", types Ticket Number and Last Name.
 * - DOES NOT click Continue.
 */
export async function fillOpenTabs(
  ticketListPath: string,
  startSNo: number,
  log: LogFn,
  progress: ProgressFn,
  port?: number
): Promise<TabFillResult> {
  _stopFillRequested = false;

  if (port) {
    await connectToBrowser(port);
  }

  const listResult = await readTicketList(ticketListPath);
  const allEntries = listResult.entries;

  if (allEntries.length === 0) {
    log('❌ Ticket list is empty or could not be parsed.');
    return {
      filledCount: 0,
      skippedRedCount: 0,
      alreadyFilledTabs: 0,
      lastFilledSNo: null,
      nextSNo: startSNo,
      completedAllTickets: false,
      stopped: false,
    };
  }

  // Find starting cursor index where entry.sNo >= startSNo
  let cursor = allEntries.findIndex(e => e.sNo >= startSNo);
  if (cursor === -1) {
    log(`ℹ️ No tickets found with S.No >= ${startSNo}. All tickets may have been processed.`);
    return {
      filledCount: 0,
      skippedRedCount: 0,
      alreadyFilledTabs: 0,
      lastFilledSNo: null,
      nextSNo: startSNo,
      completedAllTickets: true,
      stopped: false,
    };
  }

  const allPages = await getSaudiaPages(log);
  const eligibleTabs: { page: Page; tabNum: number; targetId?: string }[] = [];
  let alreadyFilledTabs = 0;
  const unresponsiveTabs: number[] = [];

  fileLog(`   [autofill] classifying ${allPages.length} tab(s)…`);
  for (let i = 0; i < allPages.length; i++) {
    const { page: p, url, targetId } = allPages[i];
    const status = await classifyTab(p, url, targetId);
    if (status === 'eligible') {
      eligibleTabs.push({ page: p, tabNum: i + 1, targetId });
    } else if (status === 'already-filled') {
      alreadyFilledTabs++;
    } else if (status === 'unresponsive') {
      unresponsiveTabs.push(i + 1);
      fileLog(`   [autofill] Tab ${i + 1} did not respond within ${TAB_CHECK_TIMEOUT_MS / 1000}s — skipped (${url})`);
    }
  }
  if (unresponsiveTabs.length) {
    log(`⚠️ ${unresponsiveTabs.length} tab(s) did not respond and were skipped: Tab ${unresponsiveTabs.join(', ')}`);
  }

  log(`──────────────────────────────────────────`);
  log(`⚡ Auto-Fill Starting from S.No. ${startSNo}`);
  log(`   Found ${eligibleTabs.length} empty Saudia tab(s) to fill (${alreadyFilledTabs} already filled, skipped).`);

  if (eligibleTabs.length === 0) {
    log('⚠️ No empty Saudia homepage tabs found. Open new Saudia tabs and try again.');
    return {
      filledCount: 0,
      skippedRedCount: 0,
      alreadyFilledTabs,
      lastFilledSNo: null,
      nextSNo: startSNo,
      completedAllTickets: false,
      stopped: false,
    };
  }

  let filledCount = 0;
  let skippedRedCount = 0;
  let lastFilledSNo: number | null = null;
  let stopped = false;

  for (let i = 0; i < eligibleTabs.length; i++) {
    if (_stopFillRequested) {
      log('🛑 Auto-Fill stopped by user.');
      stopped = true;
      break;
    }

    // Advance cursor past any red rows
    let entry: TicketListEntry | null = null;
    while (cursor < allEntries.length) {
      const candidate = allEntries[cursor];
      cursor++;
      if (candidate.isRed) {
        skippedRedCount++;
        log(`⏭️ S.No ${candidate.sNo} | Tkt: ${candidate.ticketNo} | Name: ${candidate.lastName} is RED — skipped`);
        continue;
      }
      entry = candidate;
      break;
    }

    if (!entry) {
      log('✅ Reached the end of the Reference Ticket List!');
      break;
    }

    const { page, tabNum, targetId } = eligibleTabs[i];
    progress({
      current: i + 1,
      total: eligibleTabs.length,
      currentPnr: `S.No ${entry.sNo} — ${entry.lastName}`,
    });

    // Up to 2 attempts per tab — a tab just woken from the background is often
    // too slow on the first try.
    const MAX_ATTEMPTS = 2;
    let outcome: 'filled' | 'no-manage' | 'type-failed' | 'error' = 'error';
    let lastError = '';
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        fileLog(`   [autofill] Tab ${tabNum} attempt ${attempt}: S.No ${entry.sNo}`);
        const opened = await openManageTab(page);
        if (!opened) {
          outcome = 'no-manage';
        } else {
          const tktOk = await fillInputField(page, 'input[formcontrolname="eticketnum"]', entry.ticketNo);
          const lnOk = tktOk && await fillInputField(page, 'input[formcontrolname="lastName"]', entry.lastName);
          outcome = tktOk && lnOk ? 'filled' : 'type-failed';
        }
      } catch (err) {
        outcome = 'error';
        // Keep the first line only — Playwright's multi-line call log goes to the log file
        const full = err instanceof Error ? err.message : String(err);
        lastError = full.split('\n')[0];
        fileLog(`   [autofill] Tab ${tabNum} attempt ${attempt} error: ${full}`);
      }
      if (outcome === 'filled') break;
      if (attempt < MAX_ATTEMPTS) {
        log(`   🔁 [Tab ${tabNum}] Attempt ${attempt} failed (${outcome === 'error' ? lastError : outcome}) — retrying once…`);
        await page.bringToFront().catch(() => {});
        await new Promise(r => setTimeout(r, 1500));
      }
    }

    if (outcome === 'filled') {
      filledCount++;
      lastFilledSNo = entry.sNo;
      if (targetId) _filledTargetIds.add(targetId);
      log(`✅ [Tab ${tabNum}] S.No ${entry.sNo} | Tkt: ${entry.ticketNo} | Name: ${entry.lastName} — Filled`);
    } else {
      // Step cursor back so this valid ticket goes to the next tab (never lost)
      cursor--;
      if (outcome === 'no-manage') {
        log(`⚠️ [Tab ${tabNum}] Could not open Manage form — skipping tab (S.No ${entry.sNo} moves to the next tab)`);
      } else if (outcome === 'type-failed') {
        log(`⚠️ [Tab ${tabNum}] Failed to type into inputs — S.No ${entry.sNo} moves to the next tab`);
      } else {
        log(`❌ [Tab ${tabNum}] Error after ${MAX_ATTEMPTS} tries: ${lastError} — S.No ${entry.sNo} moves to the next tab`);
      }
    }
  }

  // Determine the next active (non-red) S.No. for the next batch
  let nextSNo: number | null = null;
  let completedAllTickets = false;
  let peek = cursor;
  while (peek < allEntries.length) {
    if (!allEntries[peek].isRed) {
      nextSNo = allEntries[peek].sNo;
      break;
    }
    peek++;
  }
  if (nextSNo === null) {
    completedAllTickets = true;
    nextSNo = (lastFilledSNo ?? startSNo) + 1;
  }

  log(`──────────────────────────────────────────`);
  log(`🔔 Batch Complete! Filled: ${filledCount} tab(s) | Skipped Red: ${skippedRedCount} | Next S.No.: ${nextSNo}`);

  return {
    filledCount,
    skippedRedCount,
    alreadyFilledTabs,
    lastFilledSNo,
    nextSNo,
    completedAllTickets,
    stopped,
  };
}

export interface DedupeResult {
  totalChecked: number;
  uniquePnrs: number;
  closedCount: number;
  remainingTabs: number;
  stuckClosed: number;
  stuckFile: string | null;
}

/**
 * Saudia errors shown on the Manage form when Continue cannot open a booking.
 * Only tabs showing one of these are closed — a filled tab with no error may
 * just be slow, so it is left open.
 */
const STUCK_ERROR_PATTERNS: RegExp[] = [
  /please\s+contact\s+customer\s+care\s+to\s+manage\s+your\s+booking/i,
  /several\s+records\s+found/i,
  /we\s+couldn.t\s+find\s+this\s+booking/i,
  /booking\s+cannot\s+be\s+managed[^.]*cancel+ed/i,
];

interface StuckTab {
  tabNum: number;
  value: string;      // E-ticket number or booking reference typed in the form
  lastName: string;
  error: string;
  sNo: number | null;
}

/** Reads the Manage form on a tab. Returns null if the tab is not a stuck Manage form with a known error. */
async function readStuckTab(page: Page): Promise<{ value: string; lastName: string; error: string } | null> {
  const info = await withTimeout(page.evaluate(() => {
    const tk = document.querySelector('input[formcontrolname="eticketnum"]') as HTMLInputElement | null;
    const ln = document.querySelector('input[formcontrolname="lastName"]') as HTMLInputElement | null;
    return {
      value: tk ? tk.value.trim() : '',
      lastName: ln ? ln.value.trim() : '',
      body: (document.body?.innerText || '').slice(0, 6000),
    };
  }), TAB_CHECK_TIMEOUT_MS, 'Stuck-tab check').catch((e) => {
    if (e instanceof TimeoutError) fileLog(`   [clean] tab did not respond to stuck check — skipped (${page.url()})`);
    return null;
  });
  if (!info || !info.value) return null;

  for (const re of STUCK_ERROR_PATTERNS) {
    const m = info.body.match(re);
    if (m) {
      // Take the whole sentence/line the error sits in, for the report
      const line = info.body.split('\n').find(l => re.test(l))?.trim() || m[0];
      return { value: info.value, lastName: info.lastName, error: line.slice(0, 200) };
    }
  }
  return null;
}

/** Saves stuck tabs to "Could not open - <date time>.xlsx". Returns the file path. */
async function saveStuckReport(stuck: StuckTab[], folder: string): Promise<string> {
  fs.mkdirSync(folder, { recursive: true });

  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}${pad(d.getMinutes())}`;
  const file = path.join(folder, `Could not open - ${stamp}.xlsx`);

  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Could not open');
  ws.columns = [
    { header: 'S.No.',                 key: 'sNo',      width: 8 },
    { header: 'E-Ticket / Booking Ref', key: 'value',    width: 22 },
    { header: 'Last Name',             key: 'lastName', width: 22 },
    { header: 'Saudia Error',          key: 'error',    width: 80 },
  ];
  ws.getRow(1).font = { bold: true };
  for (const s of stuck) {
    ws.addRow({ sNo: s.sNo ?? '', value: s.value, lastName: s.lastName, error: s.error });
  }
  await wb.xlsx.writeFile(file);
  return file;
}

/**
 * 1. Closes Manage-form tabs stuck on a known Saudia error (after recording
 *    ticket / last name / error to a "Could not open" Excel file).
 * 2. Scans loaded Saudia booking tabs for their 6-char booking reference and
 *    closes duplicate tabs (keeping the first tab for each unique reference).
 */
export async function closeDuplicatePnrTabs(port: number, log: LogFn, ticketListPath?: string | null): Promise<DedupeResult> {
  await connectToBrowser(port);
  const allPages = await getSaudiaPages(log);

  const seenPnrs = new Map<string, number>();
  let totalChecked = 0;
  let closedCount = 0;

  log(`──────────────────────────────────────────`);
  log(`🧹 Scanning ${allPages.length} tab(s) for duplicate PNRs and stuck Manage tabs…`);

  // ── Step 1: stuck Manage-form tabs ──────────────────────────────────────
  const stuck: StuckTab[] = [];
  const stuckPages: { page: Page; info: StuckTab }[] = [];
  for (let i = 0; i < allPages.length; i++) {
    // Checked on every tab: loaded booking pages have no Manage form input, so they never match
    const r = await readStuckTab(allPages[i].page);
    if (r) {
      const info: StuckTab = { tabNum: i + 1, ...r, sNo: null };
      stuck.push(info);
      stuckPages.push({ page: allPages[i].page, info });
    }
  }

  let stuckClosed = 0;
  let stuckFile: string | null = null;
  if (stuck.length > 0) {
    // Look up S.No from the reference ticket list (only works when an e-ticket number was typed)
    if (ticketListPath) {
      try {
        const list = await readTicketList(ticketListPath);
        for (const s of stuck) {
          const e = list.byTicketNo.get(normalizeTicketNumber(s.value));
          if (e) s.sNo = e.sNo;
        }
      } catch { /* S.No is optional */ }
    }

    // Record FIRST — only close tabs once the report is safely saved
    try {
      const folder = ticketListPath ? path.dirname(ticketListPath) : path.join(os.homedir(), 'Documents', 'Saudia');
      stuckFile = await saveStuckReport(stuck, folder);
    } catch (err) {
      log(`   ⚠️ Could not save the "Could not open" list (${err instanceof Error ? err.message : String(err)}) — stuck tabs left OPEN`);
    }

    for (const { page, info } of stuckPages) {
      log(`   🚫 Stuck Tab ${info.tabNum}${info.sNo ? ` | S.No ${info.sNo}` : ''} | ${info.value} | ${info.lastName} | "${info.error}"`);
      if (!stuckFile) continue;
      try {
        await withTimeout(page.close(), TAB_CHECK_TIMEOUT_MS, 'Close tab');
        stuckClosed++;
      } catch (err) {
        log(`   ⚠️ Could not close stuck Tab ${info.tabNum}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (stuckFile) log(`   📄 Saved ${stuck.length} could-not-open ticket(s) to: ${stuckFile}`);
  }

  // ── Step 2: duplicate booking tabs ──────────────────────────────────────
  const closedPages = new Set(stuckPages.filter(() => !!stuckFile).map(s => s.page));
  for (let i = 0; i < allPages.length; i++) {
    const { page, url } = allPages[i];
    if (closedPages.has(page)) continue;
    const liveUrl = page.url() || url || '';
    if (!isLoadedBookingPage(liveUrl)) continue;

    totalChecked++;
    let pnr = '';

    // 1. Try URL match first (instant)
    const urlMatch = liveUrl.match(/[?&/](?:pnr|ref|booking|recordLocator)[=:/]?([A-Z0-9]{6})\b/i);
    if (urlMatch) {
      pnr = urlMatch[1].toUpperCase();
    }

    // 2. Fallback: the "Booking reference XXXXXX" label on the page.
    //    Only the labelled value is trusted — if it isn't there, the tab is left open
    //    (never guess from random 6-letter words like "SAUDIA").
    if (!pnr) {
      try {
        const bodySnippet = await withTimeout(page.evaluate(() => (document.body?.innerText || '').slice(0, 4000)), TAB_CHECK_TIMEOUT_MS, 'Read booking reference');
        const m = bodySnippet.match(/(?:Booking\s*reference|Reservation\s*code|PNR)\s*[:#]?\s*([A-Z0-9]{6})\b/i);
        if (m) {
          pnr = m[1].toUpperCase();
        }
      } catch { /* ignore */ }
    }

    if (!pnr) {
      log(`   ℹ️ Tab ${i + 1}: booking reference not visible — left open`);
      continue;
    }

    if (seenPnrs.has(pnr)) {
      const firstTab = seenPnrs.get(pnr)!;
      try {
        await withTimeout(page.close(), TAB_CHECK_TIMEOUT_MS, 'Close tab');
        closedCount++;
        log(`   🗑 Closed duplicate Tab ${i + 1} (PNR ${pnr} — already open on Tab ${firstTab})`);
      } catch (err) {
        log(`   ⚠️ Could not close duplicate Tab ${i + 1} (PNR ${pnr}): ${err instanceof Error ? err.message : String(err)}`);
      }
    } else {
      seenPnrs.set(pnr, i + 1);
    }
  }

  const updated = await connectToBrowser(port);
  log(`✅ Dedupe complete: Checked ${totalChecked} loaded booking tab(s) | Unique PNRs: ${seenPnrs.size} | Duplicates closed: ${closedCount} | Stuck (error) tabs closed: ${stuckClosed}`);

  return {
    totalChecked,
    uniquePnrs: seenPnrs.size,
    closedCount,
    remainingTabs: updated.total,
    stuckClosed,
    stuckFile,
  };
}
