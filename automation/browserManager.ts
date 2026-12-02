import { chromium } from 'playwright-core';
import type { Page, Browser, BrowserContext } from 'playwright-core';
import * as http from 'http';
import { findFrozenTabs, activateTab, withTimeout } from './cdpRaw';
import { fileLog } from './fileLog';

// ── Types ─────────────────────────────────────────────────────────────────────

export interface CdpTab {
  id:    string;
  url:   string;
  title: string;
  wsUrl: string;
}

// ── State ─────────────────────────────────────────────────────────────────────

let _tabs:    CdpTab[]         = [];
let _browser: Browser         | null = null;
let _context: BrowserContext  | null = null;
let _port:    number          = 9222;   // CDP debug port; set per-connection so multiple app instances can each target their own Chrome

// ── Internal helpers ──────────────────────────────────────────────────────────

/** Plain HTTP GET to Chrome's JSON endpoint. Never hangs. */
function fetchCdpJson(path: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    // Force IPv4 — Node.js resolves 'localhost' to ::1 (IPv6) on Windows,
    // but Chrome only binds its debug port to 127.0.0.1 (IPv4).
    const req = http.get(`http://127.0.0.1:${_port}${path}`, { timeout: 10_000 }, (res) => {
      let data = '';
      res.on('data', (chunk: string) => (data += chunk));
      res.on('end', () => {
        try { resolve(JSON.parse(data)); }
        catch (e) { reject(new Error(`Failed to parse CDP JSON: ${e}`)); }
      });
    });
    req.on('timeout', () => {
      req.destroy();
      reject(new Error(
        `Cannot reach Chrome on port ${_port}.\n` +
        `Make sure Chrome was launched with --remote-debugging-port=${_port}.`
      ));
    });
    req.on('error', (err: Error) => {
      reject(new Error(
        `Cannot reach Chrome on port ${_port}: ${err.message}\n` +
        `Launch Chrome with: chrome.exe --remote-debugging-port=${_port}`
      ));
    });
  });
}

/**
 * Tab discovery filter (used to count/select tabs on connect).
 *
 * Matches ANY saudia.com tab — including the homepage "Manage booking" form
 * that the user leaves Manage-ready before automation fills the PNR + last name
 * and clicks Continue. (The extractor in saudiaBot.ts uses a stricter check
 * that only accepts actual booking-detail URLs, which is what the tab becomes
 * AFTER Continue.)
 */
export function isSaudiaTabUrl(url: string): boolean {
  return url.toLowerCase().includes('saudia.com');
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * STEP 1 — Connect button (Screen 2).
 *
 * Uses a plain HTTP GET to Chrome's /json/list — instant, no WebSocket,
 * never hangs regardless of how many tabs are open.
 * Stores the tab list for display; the actual Playwright connection is
 * deferred until automation starts.
 */
export async function connectToBrowser(port: number = 9222): Promise<{ total: number; saudia: number }> {
  // Only drop previous Playwright connection if switching ports or disconnected.
  // Keeping _browser alive avoids slow CDP re-handshakes across 75+ tabs!
  if (_port !== port || (_browser && !_browser.isConnected())) {
    _browser = null;
    _context = null;
  }
  _port = port;

  const targets = await fetchCdpJson('/json/list') as Array<{
    id: string; type: string; url: string; title: string; webSocketDebuggerUrl?: string;
  }>;

  const usable = targets.filter(t =>
    t.type === 'page' &&
    t.url &&
    t.url !== 'about:blank' &&
    !t.url.startsWith('chrome://') &&
    !!t.webSocketDebuggerUrl
  );

  _tabs = usable.map(t => ({
    id:    t.id,
    url:   t.url,
    title: t.title,
    wsUrl: t.webSocketDebuggerUrl!,
  }));

  const saudiaCount = _tabs.filter(t => isSaudiaTabUrl(t.url)).length;
  return { total: _tabs.length, saudia: saudiaCount };
}

export interface SaudiaPage {
  page: Page;
  url:  string;   // from HTTP scan — always correct, never empty
  targetId?: string;
}

/**
 * STEP 2 — Called once when automation starts.
 * Returns { page, url } pairs for every Saudia booking tab.
 *
 * url comes from the HTTP scan (_tabs), not from page.url() — so it is
 * always correct even when Playwright's cached URL is empty.
 * Matching uses CDP target IDs (via a temporary CDPSession per page).
 */
export async function getSaudiaPages(log?: (msg: string) => void): Promise<SaudiaPage[]> {
  const say = (msg: string) => { if (log) log(msg); else fileLog(msg); };
  const t0 = Date.now();
  const secs = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;

  // ── Health check: find frozen tabs BEFORE Playwright connects ──────────────
  // Playwright waits for every tab with no per-tab limit, so one frozen tab
  // would hang the whole run. Checking also wakes up sleeping background tabs.
  say(`🩺 Checking that all tabs respond…`);
  const health = await findFrozenTabs(_port);
  fileLog(`   [health] ${health.checked} tab(s) checked in ${secs()} — frozen: ${health.frozen.length}, slowest: ${health.slowest}ms`);
  if (health.frozen.length > 0) {
    await activateTab(_port, health.frozen[0].id).catch(() => {});
    const list = health.frozen
      .map((f, i) => `   ${i + 1}) ${f.title || '(no title)'} — ${f.url}`)
      .join('\n');
    throw new Error(
      `${health.frozen.length} frozen tab(s) found — Chrome cannot talk to them, so the run would hang.\n` +
      `${list}\n` +
      `👉 The first frozen tab is now shown in Chrome. Close it (choose "Exit page" if Chrome asks), ` +
      `then click the button again. Repeat until no frozen tabs are left.`
    );
  }
  say(`   ✓ All ${health.checked} tab(s) responded (${secs()})`);

  if (!_browser || !_browser.isConnected()) {
    fileLog(`   [connect] connectOverCDP starting on port ${_port}…`);
    _browser = await withTimeout(
      chromium.connectOverCDP(`http://127.0.0.1:${_port}`, { timeout: 120_000 }),
      150_000,
      'Connecting to Chrome'
    ).catch((e) => {
      throw new Error(
        `Connecting to Chrome took too long (${e instanceof Error ? e.message : String(e)}). ` +
        `A tab may have frozen during connect — click the button again to re-check tabs, or restart Doraemon.`
      );
    });
    fileLog(`   [connect] connectOverCDP done (${secs()})`);
  } else {
    fileLog(`   [connect] reusing existing connection`);
  }

  const contexts = _browser.contexts();
  if (contexts.length === 0) {
    throw new Error('No browser context found — is Chrome open with tabs loaded?');
  }

  let allPages: Page[] = [];
  for (const ctx of contexts) allPages.push(...ctx.pages());

  if (allPages.length === 0) {
    await new Promise(r => setTimeout(r, 2000));
    allPages = [];
    for (const ctx of _browser.contexts()) allPages.push(...ctx.pages());
  }

  _context = contexts[0];

  // Build a map: targetId → CdpTab (from the HTTP scan)
  const tabById = new Map(_tabs.map(t => [t.id, t]));
  const saudiaTabIds = new Set(_tabs.filter(t => isSaudiaTabUrl(t.url)).map(t => t.id));

  // No HTTP scan data — fall back to URL-based filter with empty-URL skipping
  if (saudiaTabIds.size === 0) {
    return allPages
      .filter(p => isSaudiaTabUrl(p.url()))
      .map(p => ({ page: p, url: p.url() }));
  }

  // Match each Playwright Page to a CdpTab via CDP target ID.
  // Never call page.url() or page.evaluate() here — background tabs can hang.
  const pageTargetId = new Map<Page, string>();
  const result: SaudiaPage[] = [];
  fileLog(`   [connect] matching ${allPages.length} page(s) to tab IDs…`);
  for (const page of allPages) {
    try {
      const cdp  = await withTimeout(page.context().newCDPSession(page), 10_000, 'Open tab session');
      const info = await withTimeout(
        cdp.send('Target.getTargetInfo') as Promise<{ targetInfo: { targetId: string } }>,
        10_000,
        'Read tab ID'
      );
      cdp.detach().catch(() => {});
      const targetId = info.targetInfo.targetId;
      if (saudiaTabIds.has(targetId)) {
        const tab = tabById.get(targetId)!;
        pageTargetId.set(page, targetId);
        result.push({ page, url: tab.url, targetId });
      }
    } catch (e) {
      // CDPSession failed or timed out — last-resort URL check
      fileLog(`   [connect] tab ID lookup failed (${e instanceof Error ? e.message : String(e)}) — using URL ${page.url()}`);
      const u = page.url();
      if (isSaudiaTabUrl(u)) result.push({ page, url: u });
    }
  }

  // Fetch /json/list FRESH — Chrome returns targets in current visual left-to-right
  // order with unique `id` fields, so this is correct even when all tabs share a URL.
  let liveOrder: string[] = _tabs.map(t => t.id);   // fallback to cached scan order
  try {
    const live = await fetchCdpJson('/json/list') as Array<{ id: string; type: string }>;
    liveOrder = live.filter(t => t.type === 'page').map(t => t.id);
  } catch (e) {
    console.warn(`Could not refresh /json/list for tab order, using cached order: ${e}`);
  }

  console.log('=== /json/list TAB ORDER ===');
  liveOrder.forEach((id, i) => console.log(`json[${i}]: id=${id}`));
  console.log('=== RESULT BEFORE SORT ===');
  result.forEach((p, i) => console.log(`result[${i}]: id=${pageTargetId.get(p.page) ?? 'unknown'} url=${p.url}`));

  // Sort by the index of each page's target ID in the live /json/list order
  // (unique IDs preserve visual order even when URLs are identical).
  // A target ID missing from liveOrder must sort to the END, not the front:
  // indexOf returns -1, and -1 < every real index, so untreated it would yank
  // those tabs to position 0 and scramble the visual sequence. Map -1 → Infinity.
  const orderIndex = (p: SaudiaPage): number => {
    const idx = liveOrder.indexOf(pageTargetId.get(p.page) ?? '');
    return idx === -1 ? Number.POSITIVE_INFINITY : idx;
  };
  result.sort((a, b) => orderIndex(a) - orderIndex(b));

  console.log('=== RESULT AFTER SORT ===');
  result.forEach((p, i) => console.log(`sorted[${i}]: id=${pageTargetId.get(p.page) ?? 'unknown'} url=${p.url}`));

  fileLog(`   [connect] ${result.length} Saudia tab(s) ready (${secs()})`);
  return result;
}

export function getSaudiaTabs(): CdpTab[] {
  return _tabs.filter(t => isSaudiaTabUrl(t.url));
}

export function getAllTabs(): CdpTab[] {
  return _tabs;
}

export function isConnected(): boolean {
  return _tabs.length > 0;
}

/** Drop references only — NEVER call .close() as that kills Chrome via CDP. */
export async function disconnect(): Promise<void> {
  _browser = null;
  _context = null;
  _tabs    = [];
}

// ── Close all tabs → one fresh tab ────────────────────────────────────────────

/** Raw HTTP call to Chrome's debug endpoint (returns body text). */
function cdpHttp(method: 'GET' | 'PUT', port: number, path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path, method, timeout: 10_000 },
      (res) => {
        let data = '';
        res.on('data', (c: string) => (data += c));
        res.on('end', () => resolve(data));
      }
    );
    req.on('timeout', () => { req.destroy(); reject(new Error(`Cannot reach Chrome on port ${port}`)); });
    req.on('error', reject);
    req.end();
  });
}

export interface CloseAllResult {
  closed: number;
  failed: number;
  newTabUrl: string;
}

/**
 * Starts a clean run on the given port: opens ONE blank new tab first,
 * then closes every other tab. Chrome itself stays open (it always keeps
 * the new tab), so the debug port keeps working.
 */
export async function closeAllTabsAndOpenFresh(
  port: number,
  log: (msg: string) => void,
  newTabUrl = 'chrome://newtab/'
): Promise<CloseAllResult> {
  const list = JSON.parse(await cdpHttp('GET', port, '/json/list')) as Array<{ id: string; type: string; url: string }>;
  const oldPages = list.filter(t => t.type === 'page');
  log(`──────────────────────────────────────────`);
  log(`🧽 Close All Tabs on port ${port}: ${oldPages.length} tab(s) open`);

  // 1. Open the fresh tab FIRST so Chrome never ends up with zero tabs
  let fresh: { id?: string } = {};
  try {
    fresh = JSON.parse(await cdpHttp('PUT', port, `/json/new?${newTabUrl}`));
  } catch {
    // Older Chrome builds only accept GET for /json/new
    fresh = JSON.parse(await cdpHttp('GET', port, `/json/new?${newTabUrl}`));
  }
  if (!fresh.id) throw new Error('Could not open a new tab — no tabs were closed');
  log(`   ➕ Opened new tab: ${newTabUrl}`);

  // 2. Close every old tab
  let closed = 0;
  let failed = 0;
  for (const t of oldPages) {
    if (t.id === fresh.id) continue;
    try {
      await cdpHttp('GET', port, `/json/close/${t.id}`);
      closed++;
    } catch {
      failed++;
    }
  }

  // 3. Drop the stale Playwright connection so the next Reconnect sees the new state
  // (references only — never _browser.close(), that kills Chrome)
  _browser = null;
  _context = null;
  _tabs = [];

  log(`✅ Closed ${closed} tab(s)${failed ? ` | ${failed} could not be closed` : ''} | 1 fresh tab open — ready for a new run`);
  return { closed, failed, newTabUrl };
}
