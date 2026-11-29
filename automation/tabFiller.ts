import { Page } from 'playwright-core';
import { connectToBrowser, getSaudiaPages } from './browserManager';
import { readTicketList, TicketListEntry } from './readTicketList';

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
async function classifyTab(page: Page, knownUrl?: string, targetId?: string): Promise<'eligible' | 'already-filled' | 'not-applicable'> {
  try {
    if (targetId && _filledTargetIds.has(targetId)) {
      return 'already-filled';
    }

    const url = knownUrl || page.url();
    if (!url.toLowerCase().includes('saudia.com')) return 'not-applicable';
    if (isLoadedBookingPage(url)) return 'not-applicable';

    const liveUrl = page.url();
    if (liveUrl && isLoadedBookingPage(liveUrl)) return 'not-applicable';

    const existingVal = await page.evaluate(() => {
      const t = document.querySelector('input[formcontrolname="eticketnum"]') as HTMLInputElement | null;
      return t ? t.value.trim() : '';
    }).catch(() => '');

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

  const clickedManage = await page.evaluate(() => {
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
  }).catch(() => false);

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
  if (!(await input.isVisible({ timeout: 3000 }).catch(() => false))) {
    return false;
  }

  await input.click({ force: true, timeout: 3000 });
  await input.fill('');
  await input.pressSequentially(value, { delay: 25 });
  await input.evaluate((el: HTMLInputElement) => {
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }).catch(() => {});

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

  const allPages = await getSaudiaPages();
  const eligibleTabs: { page: Page; tabNum: number; targetId?: string }[] = [];
  let alreadyFilledTabs = 0;

  for (let i = 0; i < allPages.length; i++) {
    const { page: p, url, targetId } = allPages[i];
    const status = await classifyTab(p, url, targetId);
    if (status === 'eligible') {
      eligibleTabs.push({ page: p, tabNum: i + 1, targetId });
    } else if (status === 'already-filled') {
      alreadyFilledTabs++;
    }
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

    try {
      const opened = await openManageTab(page);
      if (!opened) {
        log(`⚠️ [Tab ${tabNum}] Could not open Manage form — skipping tab (S.No ${entry.sNo} remains unused)`);
        // Step cursor back so this valid ticket isn't lost
        cursor--;
        continue;
      }

      const tktOk = await fillInputField(page, 'input[formcontrolname="eticketnum"]', entry.ticketNo);
      const lnOk = await fillInputField(page, 'input[formcontrolname="lastName"]', entry.lastName);

      if (tktOk && lnOk) {
        filledCount++;
        lastFilledSNo = entry.sNo;
        if (targetId) _filledTargetIds.add(targetId);
        log(`✅ [Tab ${tabNum}] S.No ${entry.sNo} | Tkt: ${entry.ticketNo} | Name: ${entry.lastName} — Filled`);
      } else {
        log(`⚠️ [Tab ${tabNum}] Failed to type into inputs — S.No ${entry.sNo} remains unused`);
        cursor--;
      }
    } catch (err) {
      log(`❌ [Tab ${tabNum}] Error: ${err instanceof Error ? err.message : String(err)}`);
      cursor--;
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
}

/**
 * Scans all loaded Saudia booking tabs for their 6-char PNR and closes
 * duplicate tabs (keeping the first tab for each unique PNR).
 */
export async function closeDuplicatePnrTabs(port: number, log: LogFn): Promise<DedupeResult> {
  await connectToBrowser(port);
  const allPages = await getSaudiaPages();

  const seenPnrs = new Map<string, number>();
  let totalChecked = 0;
  let closedCount = 0;

  log(`──────────────────────────────────────────`);
  log(`🧹 Scanning ${allPages.length} tab(s) for duplicate PNRs…`);

  for (let i = 0; i < allPages.length; i++) {
    const { page, url } = allPages[i];
    const liveUrl = page.url() || url || '';
    if (!isLoadedBookingPage(liveUrl)) continue;

    totalChecked++;
    let pnr = '';

    // 1. Try URL match first (instant)
    const urlMatch = liveUrl.match(/[?&/](?:pnr|ref|booking|recordLocator)[=:/]?([A-Z0-9]{6})\b/i);
    if (urlMatch) {
      pnr = urlMatch[1].toUpperCase();
    }

    // 2. Fallback: fast body text regex for Booking reference / PNR
    if (!pnr) {
      try {
        const bodySnippet = await page.evaluate(() => (document.body?.innerText || '').slice(0, 1500));
        const m =
          bodySnippet.match(/(?:Booking\s*reference|Reservation\s*code|PNR)\s*[:#]?\s*([A-Z0-9]{6})\b/i) ||
          bodySnippet.match(/\b([A-Z0-9]{6})\b\s*(?:Manage|Confirmed|Flight)/i);
        if (m) {
          pnr = m[1].toUpperCase();
        }
      } catch { /* ignore */ }
    }

    if (!pnr) continue;

    if (seenPnrs.has(pnr)) {
      const firstTab = seenPnrs.get(pnr)!;
      try {
        await page.close();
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
  log(`✅ Dedupe complete: Checked ${totalChecked} loaded booking tab(s) | Unique PNRs: ${seenPnrs.size} | Closed: ${closedCount}`);

  return {
    totalChecked,
    uniquePnrs: seenPnrs.size,
    closedCount,
    remainingTabs: updated.total,
  };
}
