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

export function requestStopFill(): void {
  _stopFillRequested = true;
}

/**
 * Checks if a tab is already on a loaded booking details page (not homepage/manage form).
 */
function isLoadedBookingPage(url: string): boolean {
  const lower = url.toLowerCase();
  return (
    lower.includes('manage-booking') ||
    lower.includes('my-booking') ||
    lower.includes('booking-details') ||
    lower.includes('/manage/')
  );
}

/**
 * Checks if a tab is sitting on the homepage or Manage form with an EMPTY ticket input.
 * Returns 'eligible' | 'already-filled' | 'not-applicable'.
 */
async function classifyTab(page: Page): Promise<'eligible' | 'already-filled' | 'not-applicable'> {
  try {
    const url = page.url();
    if (!url.toLowerCase().includes('saudia.com')) return 'not-applicable';
    if (isLoadedBookingPage(url)) return 'not-applicable';

    const existingVal = await page.evaluate(() => {
      const t = document.querySelector('input[formcontrolname="eticketnum"]') as HTMLInputElement | null;
      return t ? t.value.trim() : '';
    }).catch(() => '');

    if (existingVal.length > 0) {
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
  const eligibleTabs: { page: Page; tabNum: number }[] = [];
  let alreadyFilledTabs = 0;

  for (let i = 0; i < allPages.length; i++) {
    const p = allPages[i].page;
    const status = await classifyTab(p);
    if (status === 'eligible') {
      eligibleTabs.push({ page: p, tabNum: i + 1 });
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

    const { page, tabNum } = eligibleTabs[i];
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
